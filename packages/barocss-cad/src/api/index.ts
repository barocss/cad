// R7: the kernel's object facade over CadPartDocument and evaluateCadPart, imported as `@barocss/cad/api` — and the one
// part implementation (Part, PartBackend) that cad-model's facade extends. See api-conventions.md §11–§12 and
// apps/cad-studio/handover/notes/api-facade-design.md.
export { part, KernelPart, kernelBackend } from './kernel.js';
export { Part, withParameters, type PartBackend, type Density, type Tool, type EdgeSelector, type FaceSelector, type FeatureInfo, type StepReport } from './part.js';
export {
  sewSpec, thickenSpec, boxSpec, cylindricalWrapSpec, cylinderSpec, extrudeSpec, thinExtrudeSpec, revolveSpec, holeSpec, filletSpec, chamferSpec, draftSpec, offsetFaceSpec, shellSpec, booleanSpec, linearPatternSpec, rectangularFeaturePatternSpec, fillFeaturePatternSpec, curveFeaturePatternSpec, circularPatternSpec, moveSpec, rotateSpec, mirrorSpec, scaleSpec, splitSpec, studioSpec, type StudioCommand,
  param, isParam, type Param, type Dim, type Bound, type Resolved,
  type FeatureSpec, type BooleanCommand, type BoxOptions, type CylindricalWrapOptions, type CylinderOptions, type DraftOptions, type ExtrudeOptions, type ThinExtrudeOptions, type RevolveOptions, type HoleOptions, type FilletOptions, type ChamferOptions, type OffsetFaceOptions,
  type RawNurbsSurface, type SewOptions, type ThickenOptions, type ShellOptions, type RectangularFeaturePatternOptions, type FillFeaturePatternOptions, type FillFeaturePatternRegion, type CurveFeaturePatternOptions, type CurveFeaturePatternPath, type RawNurbsPath, type LinearPatternOptions, type CircularPatternOptions, type MirrorOptions, type ScaleOptions, type SplitOptions,
} from './spec.js';
export { Plane, Location, Sketch, SketchStart, SketchPath, sketch, type PlaneData, type PoseData, type SketchData, type LoopSegment, type Vec2 } from './sketch.js';
export type { MassResult, MeshData } from './core.js';
export {
  BodyQuery, EdgeQuery, FaceQuery, brepSelection, brepLines, selectBody, selectFaces, selectEdges,
  type AxisName, type Bounds3, type Direction, type EdgeConvexity, type EdgeCurveKind, type EdgeInfo, type EdgeSortKey, type FaceInfo, type FaceSortKey, type FaceSurfaceKind, type Vec3,
} from './select.js';
export { BarocssError, bracketedCode, isKernelDiagnostic, kernelDiagnosticOf, refuse, type FacadeCode, type KernelDiagnostic, type KernelDiagnosticUnit, type KernelErrorDetails, type RefusalWhere } from './refusal.js';

export { planCurveFeaturePatternPath, type CurveFeaturePatternPathPlan } from './curve-feature-pattern-plan.js';
export {
  createBoxBrep,
  createCylinderBrep,
  createExtrudedBrep,
  tessellateBrepToMeshData,
  exportBrepToStep,
  exportBrepToStl,
  type BoxBrepOptions,
  type CylinderBrepOptions,
  type BrepMeshDataOptions,
  type BrepStlExportOptions,
} from './primitives.js';
export {
  deriveEdgeAnchor,
} from '../analysis/assembly-anchors.js';
export {
  sweepJointContactLimits,
  type JointContactSweepOptions,
  type JointContactSweepResult,
  type JointContactSweepSample,
} from '../assembly/contact-sweep.js';
export {
  importGeneralIGESAsBrep,
  type IGESBrepImportResult,
} from '../io/iges-general-import.js';
export {
  ellipseArcLength,
  ellipse3DArcLength,
} from '../core/ellipse-arc-length.js';
export {
  analyzeSurfaceCurvature,
  checkEdgeContinuity,
  type SurfaceDiagnosticsKind,
  type SurfaceCurvatureAnalysisOptions,
  type SurfaceCurvatureSample,
  type SurfaceCurvatureCombSample,
  type SurfaceCurvatureAnalysisResult,
  type EdgeContinuityLevel,
  type EdgeContinuityCheckOptions,
  type EdgeContinuityFaceRef,
  type EdgeContinuitySample,
  type EdgeContinuityCheckResult,
} from '../analysis/surface-diagnostics.js';
export {
  carveSolidFromViews,
  projectedCurveFromViews,
  type NamedViewPlane,
  type SilhouetteViewPlane,
  type SilhouetteViewInput,
  type CarveViewsOptions,
  type CarveSoftFilletReport,
  type CarveViewsResult,
  type ProjectedCurveViewInput,
  type ProjectedCurveFromViewsOptions,
  type ProjectedCurveBranch,
  type ProjectedCurveFromViewsResult,
} from '../features/silhouette-carve.js';
