// The document's spec schema (R4 D4: the types engine/doc.ts stores, out of chat/spec.ts unchanged).
import type { StudioDoc } from '../../doc/types';
import type { EvalResult } from '../evaluate';
import type { Predicate, RequirementCheck, StabilityCheck } from '../../doc/domainTypes';
export type { Predicate, Query, Requirement, RequirementCheck, StabilityCheck } from '../../doc/domainTypes';
export const isStabilityCheck = (check: RequirementCheck): check is StabilityCheck => 'kind' in check && check.kind === 'stability';
export const isPredicateCheck = (check: RequirementCheck): check is Predicate => !isStabilityCheck(check);
export interface Failure { req_id: string; check: string; measured: unknown; expected: string; delta?: number; entities?: string[]; feature?: string; hint: string }
export interface Report {
  model_hash: string; summary: { pass: number; fail: number; unknown: number; hard_failing: number };
  failures: Failure[]; unknowns: { req_id: string; why: string }[];
}
export type Outcome = { status: 'pass' | 'fail' | 'unknown'; measured?: unknown; delta?: number; entities?: string[]; why?: string; hint?: string };
export type Evaluate = (doc: StudioDoc) => Promise<EvalResult | null>;
export interface Validation {
  /** Mutant evaluation duration in seconds, at the existing 1 ms resolution. */
  mutants: { built: number; tried: number; duration: number; labels: string[] };
  vacuous: { req_id: string; why: string }[]; unverified: { req_id: string; why: string }[]; invariant: { req_id: string; reason: string }[];
}
// ---- the iteration policy, kept by the tools (A3.2) ------------------------------------------------------------
/** What the tools remember across a session's checks: the best snapshot, each failing requirement's rounds. */
export interface Policy {
  best?: { hash: string; pass: number; score: number; doc: StudioDoc; hardFulfilled?: boolean };
  /** Each failing requirement's last |delta| and checks run since it last improved. */
  last: Record<string, number>; rounds: Record<string, number>;
  /** Hard requirements passing at the last check: a change breaking one is refused unless it says why. */
  passedHard: string[];
  calls: number;
}
