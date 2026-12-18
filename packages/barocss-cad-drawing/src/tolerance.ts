// GD&T Tolerances, Standards Presets & 3D PMI Manufacturing Annotations (`@barocss/cad-drawing/tolerance`).
export * from '@barocss/cad-model/drawing/tolerance';
export * from '@barocss/cad-model/drawing/standard';
export {
  formatManufacturingCalloutLabel,
  resolveManufacturingCallouts,
  projectManufacturingCalloutsTo2D,
  manufacturingCalloutsToStepPmi,
  type ResolvedManufacturingCallout3D,
  type ResolveManufacturingCalloutsResult,
  type DrawingManufacturingCallout,
} from '@barocss/cad-model/drawing/manufacturingAnnotations3d';
