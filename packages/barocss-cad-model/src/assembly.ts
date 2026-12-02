// Curated domain entrypoint (`@barocss/cad-model/assembly`): mates, assembly edits, patterns, faces, cuts, definitions, drag, and explode.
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
} from './engine/stepAssembly';
export {
  parsePcbStepManifest,
  hasImportedStepAssembly,
  extractVerticalCircularBores,
  verifyPcbStepAssembly,
  evaluateStepAssemblyBodies,
  evaluateAndVerifyPcbStepAssembly,
  type PcbStepBoundsMM,
  type PcbStepMountingHoleExpectation,
  type PcbStepComponentExpectation,
  type PcbStepExportSettings,
  type PcbStepManifest,
  type ExtractedCircularBore,
  type InspectedStepOccurrence,
  type MountingHoleCheckResult,
  type FlipDiagnostics,
  type PcbComponentVerificationStatus,
  type ComponentCheckResult,
  type SharedDefinitionGroupCheck,
  type PcbStepCompletenessStatus,
  type PcbStepVerificationReport,
} from './io/pcbStepCheck';
