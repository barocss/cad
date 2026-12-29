// Curated domain entrypoint (`@barocss/cad-model/assembly`): mates, assembly edits, patterns, faces, cuts, definitions, drag, and explode.
export { checkAssembly } from './team/assembly';
export * from './assembly/mates';
export * from './assembly/edit';
export * from './assembly/looks';
export * from './assembly/patterns';
export * from './assembly/faces';
export * from './assembly/cuts';
export * from './assembly/definitions';
export * from './assembly/steps';
export * from './assembly/flexible';
export * from './assembly/drag';
export * from './assembly/explode';
export {
  importKicadPcbDocument,
  importKicadPcbDocumentAsync,
  reloadKicadPcbDocument,
  reloadKicadPcbDocumentAsync,
  reloadKicadPcbInstance,
  setKicadPcbLayerVisibility,
  setKicadPcbXRay,
  updateKicadPcbDrills,
  kicadPcbLayerOverlays,
  type KicadPcbDocumentOptions,
  type KicadPcbDocumentBuildResult,
  type KicadPcbReloadReport,
  type KicadPcbInstanceReloadReport,
} from './io/kicadPcb';
export {
  importStudioStepAssembly,
  type StudioStepAssemblyImport,
} from './engine/stepAssembly';
export {
  parsePcbStepManifest,
  pcbPopulationManifestProblem,
  hasImportedStepAssembly,
  extractVerticalCircularBores,
  extractVerticalCircularBosses,
  collectStepOccurrences,
  collectStepOccurrenceDetails,
  verifyPcbStepAssembly,
  verifyPcbStepAssemblyForManifest,
  evaluateStepAssemblyBodies,
  evaluateAndVerifyPcbStepAssembly,
  type PcbStepBoundsMM,
  type PcbStepMountingHoleExpectation,
  type PcbStepComponentExpectation,
  type PcbStepExportSettings,
  type PcbStepManifest,
  type ExtractedCircularBore,
  type InspectedStepOccurrence,
  type StepOccurrenceDetail,
  type MountingHoleCheckResult,
  type FlipDiagnostics,
  type PcbComponentVerificationStatus,
  type ComponentCheckResult,
  type SharedDefinitionGroupCheck,
  type PcbStepCompletenessStatus,
  type PcbStepVerificationReport,
} from './io/pcbStepCheck';
export {
  parsePcbEnclosureFitSpec,
  checkPcbEnclosureFit,
  type PcbFitCheckStatus,
  type ConnectorInsertionAxis,
  type EnclosureDatumSpec,
  type EnclosureMountingFitExpectation,
  type EnclosureLidClearanceExpectation,
  type SyntheticCablePlugEnvelope,
  type EnclosureConnectorPortExpectation,
  type PcbEnclosureFitSpec,
  type FitScopeAudit,
  type MountingHoleFitResult,
  type LidClearanceFitResult,
  type CablePlugInsertionFitResult,
  type ConnectorPortFitResult,
  type AssemblyInterferencePairResult,
  type PcbEnclosureFitReport,
} from './io/pcbEnclosureFit';
export {
  resolvePcbTargetInDoc,
  computePcbBoardContentKey,
  computePcbFitBoardKey,
  computePcbFitSpecKey,
  createPcbFitInspectionLedger,
  recordPcbFitInspection,
  resolvePcbFitValidity,
  comparePcbRevisions,
  applyPcbRevisionReplacement,
  type PcbRevisionAmbiguityCode,
  type PcbRevisionAmbiguity,
  type PcbRevisionResolution,
  type PcbRevisionBoardDiff,
  type PcbRevisionHoleChangeKind,
  type PcbRevisionHoleDiff,
  type PcbRevisionComponentChangeKind,
  type PcbRevisionComponentDiff,
  type PcbRevisionDiffReport,
  type ComparePcbRevisionsInput,
  type ApplyPcbRevisionOptions,
  type ApplyPcbRevisionResult,
  type PcbFitInspectionLedger,
  type PcbFitValidityStatus,
  type PcbTargetResolution,
} from './io/pcbRevision';
export * from './bom/ecoDiff';
export * from './bom/procurementManifest';
export * from './assembly/hingeCable';
export * from './assembly/batchFasteners';
export * from './io/stepNamedUcs';
export * from './assembly/partMateConnectors';
export * from './assembly/mechanismSolver';
export * from './assembly/closedLoopAccuracyCorpus';
export * from './assembly/frameIsolation';
export * from './assembly/physicalProperties';
export {
  publishComponentElement,
  unpublishComponentElement,
  listPublishedElements,
  resolvePublishedElement,
  deriveSketchInAssembly,
  updateAssemblyDerivedSketches,
  detectDerivedSketchCycles,
  validateDerivedSketchGraph,
  type PublishComponentElementInput,
  type PublishedElementBrowserEntry,
  type ResolvedPublishedTarget,
  type ResolvePublishedElementResult,
  type ComponentOccurrencePose,
  type DeriveSketchInAssemblyOptions,
  type DeriveSketchInAssemblyResult,
  type DerivedSketchDiagnostic,
  type DerivedSketchGraphValidationResult,
} from './engine/derivedSketch';
export * from './assembly/contactSets';
export * from './assembly/contactSolver';
export * from './assembly/linkedDesign';
export * from './assembly/tnpMateRematch';
export * from './assembly/replicateHoles';
export * from './assembly/knollingSequence';
export * from './routing/flexibleCableChain';
