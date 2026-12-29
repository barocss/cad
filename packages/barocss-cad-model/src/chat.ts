// Curated domain entrypoint (`@barocss/cad-model/chat`): agent tool dispatch, toolset contract, groups, merge, brief, and spec helpers.
export * from './chat/tools';
export * from './chat/toolset';
export * from './chat/contract';
export * from './chat/groups';
export * from './chat/merge';
export * from './chat/brief';
export {
  checkNameOf,
  checkRequirement,
  expectedOf,
  holeDiameterRequirementMm,
  meets,
  meetsHoleDiameterMm,
  modelHash,
} from './chat/specMeta';
export * from './chat/spec';
export { requirementEvidenceOf } from './chat/requirementEvidence';
export { isCurrentRequirement, type RequirementEvidence } from './chat/requirementEvidenceCheck';
export {
  buildTimelineScript,
  exportTimelineScript,
  replayTimelineScript,
  TIMELINE_SCRIPT_SCHEMA,
  type ExportTimelineScriptOptions,
  type ExportTimelineScriptResult,
  type ReplayTimelineScriptOptions,
  type ReplayTimelineScriptResult,
  type TimelineScriptDocument,
  type TimelineScriptFormat,
  type TimelineScriptMetadata,
  type TimelineScriptStep,
  type TimelineStepPhase,
} from './chat/timelineScript';
export * from './chat/turnGhostDiff';
export * from './chat/browserDirectApply';
export * from './chat/webMcpPolicyQualification';
export * from './team/multiAgentDelivery';
export * from './chat/agentBenchmarkQualification';
export * from './chat/localVlmVisualReview';
export {
  createSpecRequirementEvaluator,
  runWorkflowOpsWithContract,
  type WorkflowOpsContractResult,
} from './chat/effectContractWorkflow';
export {
  executeModelScript,
  type ExecuteModelScriptOptions,
  type ExecuteModelScriptResult,
} from './chat/part/history';
export {
  detectPostEvalBodyHints,
  detectRefusalSemanticHints,
  detectStepSemanticHints,
  type RefusalSemanticHintInput,
  type ScriptSemanticHint,
  type ScriptSemanticHintCode,
  type ScriptSemanticHintSeverity,
  type StepSemanticHintInput,
} from './chat/part/semanticHints';
export {
  approvalOf,
  proposalIsStale,
  proposalRevisionOf,
  rejectProposal,
  riskOf,
} from './chat/proposals';
export {
  isEmptyDiff,
  newTransactions,
  treeDiff,
  type Transactions,
  type TreeDiff,
} from './chat/transactions';
export { changeOf, factsOf } from './chat/observe';
export { verifyReferences } from './engine/references';
export { documentRevision, requirementEvidenceRevision } from './util/digest';
export {
  ASSEMBLY_SCRIPT_CALLS,
  SCRIPT_CODES,
  SCRIPT_LIMITS,
  SCRIPT_QUERY_NAMES,
  SCRIPT_VERSION,
  lex as lexModelScript,
  parse as parseModelScript,
  runScript as runModelScriptAst,
  type ScriptErrorCode,
  type ScriptHost,
  type ScriptQueryName,
  type ScriptRun,
} from './chat/script';
