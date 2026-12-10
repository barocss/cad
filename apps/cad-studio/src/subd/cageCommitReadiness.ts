/** Exact evaluation evidence belongs to one immutable session and document pair. */
export type CageBuildReceipt<S extends object, D extends object> = {
  readonly session: S;
  readonly doc: D;
  readonly status: 'pending' | 'success' | 'error';
  readonly reason?: string;
};

const CAGE_NOT_EDITING = { ok: false, reason: 'Start editing a cage before applying.' } as const;
const CAGE_GIZMO_DRAGGING = { ok: false, reason: 'Finish moving the gizmo before applying.' } as const;
const CAGE_PENDING_EVAL = { ok: false, reason: 'Checking this cage before applying. Wait for evaluation to finish.' } as const;
const CAGE_EVAL_ERROR_FALLBACK = {
  ok: false,
  reason: 'This cage could not be evaluated. Adjust it or undo the last step before applying.',
} as const;
const CAGE_READY = { ok: true, reason: 'This cage has finished evaluation and can be applied.' } as const;

/** Commit gate only: native topology/evaluation checks remain with their existing owners. */
export function cageDoneReadiness<S extends object, D extends object>(
  session: S | null, doc: D, dragging: boolean, receipt: CageBuildReceipt<S, D> | null,
): { ok: boolean; reason: string } {
  if (!session) return CAGE_NOT_EDITING;
  if (dragging) return CAGE_GIZMO_DRAGGING;
  if (!receipt || receipt.session !== session || receipt.doc !== doc || receipt.status === 'pending') {
    return CAGE_PENDING_EVAL;
  }
  if (receipt.status === 'error') {
    return receipt.reason ? { ok: false, reason: receipt.reason } : CAGE_EVAL_ERROR_FALLBACK;
  }
  return CAGE_READY;
}
