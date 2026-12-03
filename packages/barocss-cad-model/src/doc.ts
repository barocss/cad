// Curated domain entrypoint (`@barocss/cad-model/doc`): document schema, persistence, blobs, render settings, row files, command history, digests, and ZIP archives.
export * from './engine/doc';
export * from './engine/ids';
export * from './engine/container';
export * from './engine/meshSnapshot';
export * from './engine/migrate';
export * from './engine/blobs';
export * from './engine/render';
export * from './engine/sectionViews';
export * from './engine/canvases';
export * from './engine/rowFiles';
export * from './engine/bounds';
export * from './history/commandStack';
export * from './util/digest';
export * from './util/revision';
export { writeZip, type ZipEntry } from './io/zip';
export type * from './doc/kicadPcbTypes';
