// #1538: Redundant sketch constraint diagnostics & one-click auto-resolution.
// Identifies removable constraints whose removal reduces solver redundancy without lowering rank,
// prioritizing geometric/inferred constraints before user-authored driving dimensions.
import type { SolveReport } from './profile';
import {
  constraintDimensionKey,
  constraintEntries,
  isSettled,
  redundancy,
  removeConstraint,
  solveShape,
  type Polygon,
} from './rules';

export interface AutoResolveRedundantSuccess {
  ok: true;
  shape: Polygon;
  removedIds: string[];
  report: SolveReport;
}

export type AutoResolveRedundantResult =
  | AutoResolveRedundantSuccess
  | { ok: false; reason: string };

const ERR_UNSETTLED_OUTLINE: AutoResolveRedundantResult = {
  ok: false,
  reason: 'Sketch outline must be closed to auto-resolve constraints',
};

function redundantRemovalPriority(s: Polygon, id: string): number {
  const isDim = constraintDimensionKey(s, id) !== null;
  if (!isDim) {
    if (id.startsWith('rule:')) return 0;
    if (id.startsWith('h:') || id.startsWith('v:')) return 1;
    return 2;
  }
  return 3;
}

/**
 * Finds removable constraint IDs whose removal reduces `redundancy(solveShape(s))`
 * without reducing the solver rank (so geometry and DOF stay unchanged).
 * Ordered so redundant geometric rules/H-V constraints are suggested before driving dimensions.
 */
export function findRedundantConstraintIds(s: Polygon): string[] {
  if (!isSettled(s)) return [];
  const base = solveShape(s);
  if (!base.ok) return [];
  const baseRed = redundancy(base);
  if (baseRed <= 0) return [];

  const candidates = constraintEntries(s)
    .filter(e => e.removable)
    .sort((a, b) => redundantRemovalPriority(s, a.id) - redundantRemovalPriority(s, b.id));

  const out: string[] = [];
  for (const entry of candidates) {
    const next = removeConstraint(s, entry.id);
    const solvedNext = solveShape(next);
    if (solvedNext.ok && solvedNext.rank === base.rank && redundancy(solvedNext) < baseRed) {
      out.push(entry.id);
    }
  }
  return out;
}

/**
 * Iteratively removes redundant constraints (preserving driving dimensions over geometric hints
 * whenever both are redundant) until `redundancy === 0` while keeping solver rank unchanged.
 */
export function autoResolveRedundantConstraints(s: Polygon): AutoResolveRedundantResult {
  if (!isSettled(s)) return ERR_UNSETTLED_OUTLINE;
  let cur = s;
  let curSolved = solveShape(cur);
  if (!curSolved.ok) return { ok: false, reason: curSolved.reason };
  const removedIds: string[] = [];
  const maxSteps = Math.max(1, constraintEntries(cur).length);

  for (let step = 0; step < maxSteps && redundancy(curSolved) > 0; step++) {
    const redundantIds = findRedundantConstraintIds(cur);
    if (redundantIds.length === 0) break;
    const dropId = redundantIds[0];
    const next = removeConstraint(cur, dropId);
    const nextSolved = solveShape(next);
    if (!nextSolved.ok || nextSolved.rank !== curSolved.rank) break;
    removedIds.push(dropId);
    cur = {
      ...next,
      points: nextSolved.points,
      bulges: nextSolved.bulges,
      ...(next.circles ? { circles: next.circles.map((c, j) => ({ ...c, c: nextSolved.circles[j] ?? c.c })) } : {}),
    };
    curSolved = nextSolved;
  }

  return { ok: true, shape: cur, removedIds, report: curSolved };
}
