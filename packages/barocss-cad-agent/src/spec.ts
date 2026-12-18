// Design Specification Verification, Requirement Evidence & Agent Qualification (`@barocss/cad-agent/spec`).
export * from '@barocss/cad-model/chat/spec';
export {
  checkNameOf,
  checkRequirement,
  expectedOf,
  holeDiameterRequirementMm,
  meets,
  meetsHoleDiameterMm,
  modelHash,
} from '@barocss/cad-model/chat/specMeta';
export { requirementEvidenceOf } from '@barocss/cad-model/chat/requirementEvidence';
export { isCurrentRequirement, type RequirementEvidence } from '@barocss/cad-model/chat/requirementEvidenceCheck';
export * from '@barocss/cad-model/chat/webMcpPolicyQualification';
export * from '@barocss/cad-model/chat/agentBenchmarkQualification';
