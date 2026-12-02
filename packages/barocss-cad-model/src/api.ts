// R7: `@barocss/cad-model/api` — the object facade (src/api/), through the package's `./*` export.
export * from './api/index';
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
