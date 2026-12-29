// Curated domain entrypoint (`@barocss/cad-model/sketch`): sketch types, planes, profiles, loops, rules, selection, and DXF import.
export * from './sketch/types';
export {
  bezierCurve,
  bezierError,
  bezierPoint,
  bezierSamples,
  bezierTangent,
  CUBIC_BEZIER_KNOTS,
  cubicBezierArcLength,
  cubicBezierBounds,
  cubicBezierToNurbsSegment,
  nurbsSegmentToCubicBezier,
  wellFormedBezier,
  wellFormedBezierSegment,
} from './sketch/bezier';
export * from './sketch/loops';
export * from './sketch/plane';
export * from './sketch/rules';
export * from './sketch/profile';
export * from './sketch/reopen';
export * from './sketch/select';
export * from './sketch/settle';
export * from './sketch/osnap';
export * from './sketch/trim';
export * from './sketch/dxfRead';
export {
  importSvgToSketchNode,
  importSvgToDoc,
  type SvgSketchNodeOptions,
  type SvgSketchNodeImportResult,
  type SvgDocImportResult,
} from './sketch/svgImport';
export * from './sketch/equationCurve';
export * from './sketch/explodeText';
export * from './sketch/traceImage';
export { drivingDimensions, drivingValue } from './sketch/outlineFields';
export * from './sketch/offset';
export * from './sketch/offsets';
export { nextIdOf, sidesOf, withIds } from './sketch/entityIds';
export * from './sketch/redundant';
export * from './sketch/gcsBridge';
export * from './sketch/rigidBlock';
export { liveBand, makeBand } from './sketch/band';
export { canChamferWithTwoSetbacks, chamferCorner, roundCorner } from './sketch/corner';
export { editChamferSetbacks, editTwoDistanceChamfer, savedChamferSetback, savedTwoDistanceChamfer } from './sketch/chamferEdit';
export { prepareStraightCornerBatch } from './sketch/cornerBatch';
export { editFilletRadii, savedFilletRadius } from './sketch/filletEdit';
export * from './sketch/conicBlend';
export * from './sketch/autoConstrain';
export * from './sketch/autoRegions';
export {
  extendToNext,
  previewExtendToNext,
  type ExtendEndSelection,
  type ExtendToNextOptions,
  type ExtendToNextResult,
} from './sketch/extend';
export * from './sketch/mirror';
export * from './sketch/project3d';
export {
  resolveAssociativeSketchProjections,
  type AssociativeProjectionStatus,
  type ResolveAssociativeSketchProjectionsResult,
} from './engine/associativeSketchProjection';
export {
  inspectSketchProjections,
  breakSketchProjectionLink,
} from './engine/part';
export * from './sketch/clipboard';
export * from './sketch/circularPattern';
export * from './sketch/associativePattern';
export * from './sketch/parametricConstraints';
export * from './sketch/masterSketch';
export {
  deriveSketchFromPublished,
  inspectDerivedSketchLinks,
  updateDerivedSketches,
  updateWorkspaceDerivedSketches,
  isReadOnlyDerivedSketch,
  assertSketchEditable,
  breakDerivedSketchLink,
  type DeriveSketchOptions,
  type DeriveSketchResult,
  type DerivedSketchLinkInspection,
  type UpdateDerivedSketchesOptions,
  type DerivedSketchNodeUpdateReport,
  type UpdateDerivedSketchesResult,
  type UpdateWorkspaceDerivedSketchesResult,
  type BreakDerivedSketchLinkResult,
} from './engine/derivedSketch';
export * from './sketch/vectorNetwork';
export * from './sketch/analyticFillet';
export * from './sketch/cubicBezierMath';
export * from './sketch/cornerSmoothingG2';
export * from './sketch/outlineStroke';
export * from './sketch/shapeBounds2d';
export * from './sketch/vectorNetworkOps';
export * from './sketch/sketchGraphSolverExtras';
export * from './sketch/sketchGraphOps';
export * from './sketch/sketchGraphMigration';
export * from './sketch/regionRefRematch';
export * from './sketch/planarLoops3d';
export * from './sketch/parametricProfiles';
export type { Pt2 } from './sketch/associativePattern';
export * from './frames/sketch3dCurves';
export {
  evaluateCurve,
  extractMinimalCurveRegions,
  locateInRegion,
  mergeCurveRegions,
  regionInteriorPoint,
  regionMoments,
  solveGcs2D,
  type CurveRegion2,
  type CurveSegment2,
  type GcsCircle2,
  type GcsConstraint2,
  type GcsLine2,
  type GcsPoint2,
  type GcsSketch2,
  type GcsSolveResult2,
} from '@barocss/cad';
