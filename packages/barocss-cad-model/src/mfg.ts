// Curated domain entrypoint (`@barocss/cad-model/mfg`): manufacturing checks and outputs for 3D printing, moulding, CNC machining, and casting.
export * from './print/rules';
export * from './print/layers';
export * from './print/threemf';
export * from './print/buildPlateLayout';
export * from './print/export3mf';
export * from './engine/printBed';
export * from './app/printFace';
export * from './print/thumbnailPng';
export { meshToStl, meshToNamedFaceAsciiStl, lumpStls } from './engine/stl';
export * from './mould/parting';
export * from './mould/undercut';
export * from './mould/walls';
export * from './mould/draft';
export * from './mould/quote';
export * from './machining/report';
export * from './machining/camPackage';
export * from './machining/camJobAgent';
export * from './machining/engrave';
export * from './machining/access';
export * from './machining/stock';
export * from './machining/holes';
export * from './casting/report';
export * from './casting/pattern';
export * from './casting/allowances';

export * from './print/printFacePlacement';
export * from './app/printFacePlacement';
export * from './app/printPlacementAssessment';
export {
  MATERIALS_DATA,
  allPrinterProfiles,
  createCustomPrinterProfile,
  printerProfile,
  processProfile,
  readCustomPrinters,
  type CustomPrinterInput,
  type PrinterProfile,
  type ProcessProfile,
} from './doc/materials';
export * from './print/dfmPins';
export * from './print/fitCoupon';
export * from './io/laserCutDxf';
export * from './print/slicer3mf';
export * from './print/sacrificialBridge';
export * from './print/manufacturingSetups';
