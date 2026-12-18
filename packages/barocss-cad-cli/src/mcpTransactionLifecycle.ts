// Pure-TypeScript transaction preview/commit lifecycle contract for structured MCP (#4794).
// Zero runtime imports.

export type TransactionStatus = 'pending' | 'committed' | 'discarded' | 'stale';

export type TransactionDecisionReason =
  | 'ok'
  | 'discarded'
  | 'revision_mismatch'
  | 'approval_required'
  | 'not_pending';

export interface TransactionDiffSummary {
  readonly addedIds: readonly string[];
  readonly modifiedIds: readonly string[];
  readonly removedIds: readonly string[];
  readonly brokenRefs: readonly string[];
}

export interface McpTransactionPreview {
  readonly id: string;
  readonly baseRevision: number;
  readonly status: TransactionStatus;
  readonly diff: TransactionDiffSummary;
  readonly warnings: readonly string[];
  readonly requiresApproval: boolean;
  readonly approved: boolean;
}

export interface CreateTransactionPreviewOptions {
  readonly id: string;
  readonly baseRevision: number;
  readonly diff: Partial<TransactionDiffSummary>;
  readonly warnings?: readonly string[];
  readonly requiresApproval?: boolean;
  readonly approved?: boolean;
}

export interface TransactionCommitDecision {
  readonly allowed: boolean;
  readonly reason: TransactionDecisionReason;
  readonly preview: McpTransactionPreview;
  readonly currentRevision: number;
}

function assertRevision(revision: number, name: string): void {
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
}

export function createTransactionPreview(
  options: CreateTransactionPreviewOptions,
): McpTransactionPreview {
  if (!options.id || typeof options.id !== 'string') {
    throw new RangeError('Transaction preview id must be a non-empty string');
  }
  assertRevision(options.baseRevision, 'baseRevision');

  const diff: TransactionDiffSummary = {
    addedIds: [...(options.diff.addedIds ?? [])],
    modifiedIds: [...(options.diff.modifiedIds ?? [])],
    removedIds: [...(options.diff.removedIds ?? [])],
    brokenRefs: [...(options.diff.brokenRefs ?? [])],
  };

  const hasDestructiveChanges = diff.removedIds.length > 0 || diff.brokenRefs.length > 0;
  const requiresApproval = options.requiresApproval ?? hasDestructiveChanges;

  return {
    id: options.id,
    baseRevision: options.baseRevision,
    status: 'pending',
    diff,
    warnings: [...(options.warnings ?? [])],
    requiresApproval,
    approved: options.approved ?? false,
  };
}

export function evaluateTransactionCommit(
  preview: McpTransactionPreview,
  currentRevision: number,
  options: { readonly approved?: boolean } = {},
): TransactionCommitDecision {
  assertRevision(currentRevision, 'currentRevision');

  if (preview.status !== 'pending') {
    return {
      allowed: false,
      reason: 'not_pending',
      preview,
      currentRevision,
    };
  }

  if (currentRevision !== preview.baseRevision) {
    return {
      allowed: false,
      reason: 'revision_mismatch',
      preview: { ...preview, status: 'stale' },
      currentRevision,
    };
  }

  const approved = options.approved ?? preview.approved;
  if (preview.requiresApproval && !approved) {
    return {
      allowed: false,
      reason: 'approval_required',
      preview,
      currentRevision,
    };
  }

  return {
    allowed: true,
    reason: 'ok',
    preview: { ...preview, approved, status: 'committed' },
    currentRevision,
  };
}

export function discardTransactionPreview(
  preview: McpTransactionPreview,
): TransactionCommitDecision {
  if (preview.status !== 'pending') {
    return {
      allowed: false,
      reason: 'not_pending',
      preview,
      currentRevision: preview.baseRevision,
    };
  }

  return {
    allowed: true,
    reason: 'discarded',
    preview: { ...preview, status: 'discarded' },
    currentRevision: preview.baseRevision,
  };
}
