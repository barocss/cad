/**
 * CLI & MCP surface for BOM Sourcing Records & Substitute Approval Gate (#4913).
 *
 * Agents can add candidate vendor sourcing records, inspect structured spec diffs,
 * query approval/rollup status, and export consistent purchase CSVs.
 * Substitute approval and rejection are explicitly enforced as user-only actions.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BOM_SOURCING_LEDGER_SCHEMA,
  SourcingApprovalError,
  approveSubstitutePart,
  attachSourcingRecord,
  compareSourcingSpecs,
  createSourcingLedger,
  exportSourcingPurchaseCsv,
  proposeSubstitutePart,
  rejectSubstitutePart,
  rollupApprovedSourcingTotals,
  verifySourcingRecordIntegrity,
  type BomSourcingLineInput,
  type BomSourcingRollupReport,
  type CreateSourcingRecordInput,
  type RollupSourcingOptions,
  type SourcingLedger,
  type SourcingRecord,
  type SourcingSpecValue,
  type SpecComparisonResult,
  type SubstituteApprovalDecision,
} from '@barocss/cad-model/api';
import { writeAtomicBytes } from './refusal.ts';

export const BOM_SOURCING_USER_APPROVAL_NOTICE =
  'Substitute part approval and rejection are user-only actions. Agents may add sourcing records, compare specs, query approval status, and export purchase CSVs, never self-approve substitutes.';

export type BomSourcingAction =
  | 'add_record'
  | 'compare_specs'
  | 'status'
  | 'export_csv'
  | 'approve'
  | 'reject';

export interface BomSourcingRequest {
  readonly action: BomSourcingAction;
  readonly surface: 'cli' | 'mcp';
  readonly ledgerPath?: string;
  readonly ledger?: SourcingLedger;
  readonly record?: CreateSourcingRecordInput;
  readonly partId?: string;
  readonly requiredSpecs?: Readonly<Record<string, SourcingSpecValue>>;
  readonly statedSpecs?: Readonly<Record<string, SourcingSpecValue>>;
  readonly lines?: readonly BomSourcingLineInput[];
  readonly targetCurrency?: string;
  readonly budgetLimit?: { readonly amount: number; readonly currency: string };
  readonly now?: string;
  readonly staleAfterDays?: number;
  readonly outCsvPath?: string;
  readonly recordId?: string;
  readonly actor?: string;
  readonly actorRole?: 'user' | 'agent';
  readonly reason?: string;
  readonly decidedAt?: string;
}

export interface BomSourcingResult {
  readonly ok: true;
  readonly action: BomSourcingAction;
  readonly approvalPolicy: 'user_only';
  readonly approvalNotice: string;
  readonly ledgerPath?: string;
  readonly record?: SourcingRecord;
  readonly decision?: SubstituteApprovalDecision;
  readonly comparison?: SpecComparisonResult;
  readonly recordComparisons?: readonly {
    readonly recordId: string;
    readonly vendor: string;
    readonly approvalStatus: SourcingRecord['approvalStatus'];
    readonly specComparison: SpecComparisonResult;
  }[];
  readonly rollup?: BomSourcingRollupReport;
  readonly csv?: string;
  readonly outCsvPath?: string;
}

export function loadSourcingLedgerFile(ledgerPath: string): SourcingLedger {
  const abs = resolve(ledgerPath);
  if (!existsSync(abs)) {
    return createSourcingLedger();
  }
  const raw = JSON.parse(readFileSync(abs, 'utf8')) as SourcingLedger;
  if (!raw || typeof raw !== 'object' || raw.schema !== BOM_SOURCING_LEDGER_SCHEMA || !Array.isArray(raw.records) || !Array.isArray(raw.auditLog)) {
    throw new SourcingApprovalError('INVALID_INPUT', `Invalid sourcing ledger file at ${abs}.`);
  }
  for (const r of raw.records) {
    verifySourcingRecordIntegrity(r);
  }
  return raw;
}

export function saveSourcingLedgerFile(ledgerPath: string, ledger: SourcingLedger): string {
  const abs = resolve(ledgerPath);
  writeAtomicBytes(abs, Buffer.from(JSON.stringify(ledger, null, 2) + '\n', 'utf8'));
  return abs;
}

function resolveLedger(req: BomSourcingRequest): { ledger: SourcingLedger; ledgerPath?: string } {
  if (req.ledger) return { ledger: req.ledger, ...(req.ledgerPath ? { ledgerPath: resolve(req.ledgerPath) } : {}) };
  if (req.ledgerPath) {
    const abs = resolve(req.ledgerPath);
    return { ledger: loadSourcingLedgerFile(abs), ledgerPath: abs };
  }
  return { ledger: createSourcingLedger() };
}

export function executeBomSourcingAction(req: BomSourcingRequest): BomSourcingResult {
  const { ledger, ledgerPath } = resolveLedger(req);
  const timeOpts = {
    ...(req.now !== undefined ? { now: req.now } : {}),
    ...(req.staleAfterDays !== undefined ? { staleAfterDays: req.staleAfterDays } : {}),
  };

  switch (req.action) {
    case 'add_record': {
      if (!req.record) {
        throw new SourcingApprovalError('INVALID_INPUT', '`record` is required for action "add_record".');
      }
      const res = req.record.isSubstitute
        ? proposeSubstitutePart(ledger, req.record, timeOpts)
        : attachSourcingRecord(ledger, req.record, timeOpts);
      if (ledgerPath) saveSourcingLedgerFile(ledgerPath, res.ledger);
      return {
        ok: true,
        action: 'add_record',
        approvalPolicy: 'user_only',
        approvalNotice: BOM_SOURCING_USER_APPROVAL_NOTICE,
        ...(ledgerPath ? { ledgerPath } : {}),
        record: res.record,
      };
    }

    case 'compare_specs': {
      if (!req.requiredSpecs) {
        throw new SourcingApprovalError('INVALID_INPUT', '`requiredSpecs` is required for action "compare_specs".');
      }
      if (req.statedSpecs !== undefined) {
        return {
          ok: true,
          action: 'compare_specs',
          approvalPolicy: 'user_only',
          approvalNotice: BOM_SOURCING_USER_APPROVAL_NOTICE,
          ...(ledgerPath ? { ledgerPath } : {}),
          comparison: compareSourcingSpecs(req.requiredSpecs, req.statedSpecs),
        };
      }
      const matches = req.partId
        ? ledger.records.filter(r => r.partId === req.partId)
        : ledger.records;
      const recordComparisons = matches.map(r => ({
        recordId: r.id,
        vendor: r.vendor,
        approvalStatus: r.approvalStatus,
        specComparison: compareSourcingSpecs(req.requiredSpecs, r.statedSpecs),
      }));
      return {
        ok: true,
        action: 'compare_specs',
        approvalPolicy: 'user_only',
        approvalNotice: BOM_SOURCING_USER_APPROVAL_NOTICE,
        ...(ledgerPath ? { ledgerPath } : {}),
        recordComparisons,
      };
    }

    case 'status':
    case 'export_csv': {
      if (!Array.isArray(req.lines)) {
        throw new SourcingApprovalError('INVALID_INPUT', '`lines` array is required for action "' + req.action + '".');
      }
      const rollupOpts: RollupSourcingOptions = {
        ...timeOpts,
        ...(req.targetCurrency ? { targetCurrency: req.targetCurrency } : {}),
        ...(req.budgetLimit ? { budgetLimit: req.budgetLimit } : {}),
      };
      const rollup = rollupApprovedSourcingTotals(req.lines, ledger, rollupOpts);
      if (req.action === 'status') {
        return {
          ok: true,
          action: 'status',
          approvalPolicy: 'user_only',
          approvalNotice: BOM_SOURCING_USER_APPROVAL_NOTICE,
          ...(ledgerPath ? { ledgerPath } : {}),
          rollup,
        };
      }
      const csv = exportSourcingPurchaseCsv(rollup);
      let outCsvPath: string | undefined;
      if (req.outCsvPath) {
        outCsvPath = resolve(req.outCsvPath);
        writeAtomicBytes(outCsvPath, Buffer.from(csv, 'utf8'));
      }
      return {
        ok: true,
        action: 'export_csv',
        approvalPolicy: 'user_only',
        approvalNotice: BOM_SOURCING_USER_APPROVAL_NOTICE,
        ...(ledgerPath ? { ledgerPath } : {}),
        rollup,
        csv,
        ...(outCsvPath ? { outCsvPath } : {}),
      };
    }

    case 'approve':
    case 'reject': {
      if (req.surface === 'mcp' || req.actorRole === 'agent') {
        throw new SourcingApprovalError(
          'AGENT_APPROVAL_FORBIDDEN',
          BOM_SOURCING_USER_APPROVAL_NOTICE,
          { surface: req.surface, action: req.action },
        );
      }
      if (!req.recordId || !req.actor || !req.reason) {
        throw new SourcingApprovalError('INVALID_INPUT', `\`recordId\`, \`actor\`, and \`reason\` are required for action "${req.action}".`);
      }
      const decidedAt = req.decidedAt ?? req.now ?? new Date().toISOString();
      const res = req.action === 'approve'
        ? approveSubstitutePart(
            ledger,
            {
              recordId: req.recordId,
              actor: req.actor,
              actorRole: 'user',
              reason: req.reason,
              approvedAt: decidedAt,
              ...(req.requiredSpecs ? { requiredSpecs: req.requiredSpecs } : {}),
            },
            timeOpts,
          )
        : rejectSubstitutePart(
            ledger,
            {
              recordId: req.recordId,
              actor: req.actor,
              actorRole: 'user',
              reason: req.reason,
              rejectedAt: decidedAt,
              ...(req.requiredSpecs ? { requiredSpecs: req.requiredSpecs } : {}),
            },
            timeOpts,
          );
      if (ledgerPath) saveSourcingLedgerFile(ledgerPath, res.ledger);
      return {
        ok: true,
        action: req.action,
        approvalPolicy: 'user_only',
        approvalNotice: BOM_SOURCING_USER_APPROVAL_NOTICE,
        ...(ledgerPath ? { ledgerPath } : {}),
        record: res.record,
        decision: res.decision,
      };
    }

    default:
      throw new SourcingApprovalError('INVALID_INPUT', `Unsupported bom_sourcing action "${String(req.action)}".`);
  }
}
