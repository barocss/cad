// Curated domain entrypoint (`@barocss/cad-model/doc`): document schema, persistence, blobs, render settings, row files, command history, digests, and ZIP archives.
export * from './engine/doc';
export * from './engine/ids';
export * from './engine/container';
export * from './engine/trustedCache';
export * from './engine/meshSnapshot';
export * from './engine/migrate';
export * from './engine/schemaMigration';
export * from './engine/blobs';
export * from './engine/render';
export * from './engine/sectionViews';
export * from './engine/canvases';
export * from './engine/rowFiles';
export * from './engine/bounds';
export * from './history/commandStack';
export * from './util/digest';
export * from './util/revision';
export {
  FIXED_ZIP_DOS_DAY,
  FIXED_ZIP_DOS_TIME,
  isZipContainer,
  readZip,
  writeDeterministicZip,
  writeZip,
  type ZipEntry,
} from './io/zip';
export * from './io/designContainer';
export type * from './doc/kicadPcbTypes';
export type * from './doc/designFormTypes';
export { dimNumber, isReservedParameterIdentifier, splitInlineParamAssignment, type Dim } from './doc/dim';
export { renumber } from './doc/renumber';
export { featureLabel } from './doc/labels';
export { MM_PER_INCH } from './util/units';
export * from './doc/featureNodeRegistry';
export * from './doc/pluginNodeResolve';
export * from './doc/frameIsolation';
export * from './doc/physicalOverride';
export * from './doc/contactSets';
export type * from './doc/manufacturingSetupTypes';
export * from './doc/pluginNamespace';
export * from './doc/customSolverFeature';
export {
  REJECTED_CANDIDATE_LEDGER_SCHEMA,
  type RejectedCandidateFinding,
  type RejectedCandidateGateSummary,
  type RejectedCandidateGateVerdict,
  type RejectedCandidateReason,
  type RejectedCandidateRecord,
  type RejectedCandidateRecordBody,
} from './doc/workflowTypes';
