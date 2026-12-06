import type { Requirement } from '../engine/schema/spec';
import type { Freshness, Result } from '../team/freshness';

export interface RequirementEvidenceRow {
  requirement?: Requirement;
  result: Result;
  freshness: Freshness;
}

export interface RequirementEvidence {
  format: 'barocss-requirement-evidence';
  version: 1;
  checker: 'checkSpec';
  revision: string;
  documentRevision: string;
  part: string;
  definitionRevision: string;
  evidence: RequirementEvidenceRow[];
}

export function isCurrentRequirement(row: RequirementEvidenceRow, part: string, revision: string): boolean {
  const { result, requirement, freshness } = row;
  return result.kind === 'requirement' && (result.part ?? 'base') === part && result.run === revision &&
    result.subject === requirement?.id && !result.late && result.status === 'ok' && freshness.state === 'current' &&
    (result.number === null || Number.isFinite(result.number));
}
