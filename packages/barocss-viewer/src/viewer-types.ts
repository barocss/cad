import type { AdaptiveCurveSamplingResult, WideAdaptiveCurveSamplingResult, CadAssemblyResult,
  CadAssemblyInstancePointQuery, CadAssemblyInstancePointResult } from '@barocss/cad';
import type { BaroCadNativeResult } from '@barocss/cad-interop/native';
import type { BaroCadDocumentPrimitiveBindingV2, BaroCadDocumentPrimitiveOptionsV2,
  CadDocumentResult } from '@barocss/cad-interop/native';
import type { BaroCadModelSetResult } from '@barocss/cad-interop/native';
import type { MeshCamera, MeshLighting, PreviewPacket, SurfaceMaterialBinding,
  UniformCurvePreview, SelectedUniformCurvePreview, QualifiedFaceSceneV0 } from '@barocss/gpu';
import type { ViewerDisplayMeshStateV0 } from './display-mesh.js';
import type { ViewerClothFrameV0 } from './cloth-frame.js';
import type { ViewerAssemblyInstanceBinding } from './assembly.js';
import type { ViewerShellState } from './shell-graph.js';
import type { ViewerFallbackMode, ViewerRenderBackend } from './fallback-presenter.js';
import type { ViewerBackendPreference } from './cpu-renderer.js';

export type Vec3 = [number, number, number];
/** A vector only read (gpu's readonly Vec3 passes as one, R7.3c). */
export type ReadVec3 = readonly [number, number, number];
export type Quat = [number, number, number, number];

export type ViewerAssemblyPointQuery = CadAssemblyInstancePointQuery;
export type ViewerAssemblyPoint = CadAssemblyInstancePointResult;
export interface ViewerAssemblyPointDistance {
  first: ViewerAssemblyPoint;
  second: ViewerAssemblyPoint;
  distanceMM: number;
  metric: 'straight-line';
  space: 'assembly-space-xyz';
  certification: 'not-certified';
}

/**
 * Device recreation does not establish that a frame or its pixels have been restored. `recovery-failed`: the GPU core
 * could not replace a lost device; the view stays blank until the page makes a new viewer. `cause` is the core's failure.
 */
export type ViewerDeviceEvent = { type: 'lost' } | { type: 'recreated' } | { type: 'recovery-failed'; message: string; cause: unknown };
export interface ViewerOptions {
  mmToSceneUnit: number;
  background: Vec3;
  lighting?: MeshLighting;
  onDeviceEvent?: (event: ViewerDeviceEvent) => void;
  /** Preferred render backend (`'auto'` degrades WebGPU -> WebGL2 -> CPU; `'cpu'` forces deterministic software rasterization). */
  backend?: ViewerBackendPreference;
  /** Optional fallback backend strategy when WebGPU is unavailable (default: `'none'`; use `'auto'` or `createUniversalViewer` for fallback degradation). */
  fallback?: ViewerFallbackMode;
  /** Invoked once the active render backend (`'webgpu'`, `'webgl2'`, `'cpu'`, or `'2d-canvas'`) is selected. */
  onBackendSelected?: (backend: ViewerRenderBackend, reason: string | null) => void;
}
export interface ViewerLightingCapabilities {
  supported: boolean;
  reason: string | null;
  lighting: MeshLighting;
  defaultLighting: MeshLighting;
  unsupported: { environmentMap: string; shadows: string; postProcessing: string };
}
export interface ViewerPointerControlOptions {
  onError?: (error: unknown) => void;
  /** Trace visible model surface under cursor/center as rotation pivot (#3876). */
  tracedPivot?: boolean;
  /** Stop wheel and drag zoom before penetrating model surfaces (#3876). */
  stopZoomAtModel?: boolean;
  /** Minimum scene-unit clearance from picked surface when `stopZoomAtModel` is enabled. */
  minSurfaceClearanceScene?: number;
  /** Lock horizon to `worldUp` during traced-pivot orbit (#3876). */
  keepHorizonLevel?: boolean;
  /** Unit world-up vector when `keepHorizonLevel` is enabled (default `[0, 1, 0]`). */
  worldUp?: ReadVec3;
  /** Enable Ctrl/Alt + primary drag vertical zoom using the same `stopZoomAtModel` boundary (#3876). */
  enableDragZoom?: boolean;
  /** Emitted when the traced pivot indicator visibility or 3D position changes during rotation. */
  onPivotIndicatorChange?: (state: {
    readonly visible: boolean;
    readonly positionScene: ReadVec3 | null;
    readonly source: 'surface' | 'visible-bounds-center' | 'camera-target' | null;
    readonly opacity: number;
  }) => void;
}
export interface ViewerPointerControls { dispose(): void }
export interface ViewerKeyboardControlOptions { onError?: (error: unknown) => void }
export interface ViewerKeyboardControls { dispose(): void }
export interface NativeLoadOptions { sourceVersion: 0; countU: number; countV: number }
export interface ViewerNativeCurveLoadOptions extends NativeLoadOptions {
  curveDisplay: { chordToleranceMM: number; maxSegments: number; maxDepth: number };
}
export interface ViewerNativeCurveLoadOptionsV1 extends NativeLoadOptions {
  curveDisplay: { version: 1; chordToleranceMM: number; maxSegments: number; maxDepth: number };
}
export interface ViewerRef { modelId: string; surfaceId: string }
export interface ViewerSurfaceMaterial { ref: ViewerRef; binding: SurfaceMaterialBinding }
/** A terminal failure keeps the old CPU scene but has no live presentation. */
export type ViewerQualifiedFaceAppearanceHandoffResult =
  | { readonly ok: false; readonly stage: 'preflight'; readonly error: Error }
  | { readonly ok: false; readonly stage: 'retirement' | 'mount';
      readonly previousScene: QualifiedFaceSceneV0; readonly error: Error }
  | { readonly ok: true; readonly stage: 'ready'; readonly previousScene: QualifiedFaceSceneV0 };
export type ViewerGeometryRef =
  | ({ kind: 'surface' } & ViewerRef)
  | ({ kind: 'curve' } & ViewerCurveRef);
export interface PreparedReviewCandidate {
  camera: MeshCamera;
  visible: ViewerGeometryRef[];
  hidden: ViewerGeometryRef[];
  surface: ViewerRef | null;
  selection: ViewerGeometryRef | null;
}
export interface ViewerPacket { modelId: string; packet: PreviewPacket }
/** Actual Physics metre positions mapped by the host; Viewer owns the copied display frame. */
export interface ViewerFluidFrameV0 {
  version: 0;
  contextId: string;
  sceneRevision: string;
  stepIndex: number;
  particleCount: 256;
  positionsM: Float64Array;
}
export interface ViewerNativeSurfaceParameter extends ViewerRef { u: number; v: number }
export interface ViewerNativeSurfacePoint {
  ref: ViewerRef;
  u: number;
  v: number;
  pointMM: Vec3;
}
export interface ViewerNativeSurfaceMeasurement {
  first: ViewerNativeSurfacePoint;
  second: ViewerNativeSurfacePoint;
  distanceMM: number;
  space: 'native-authored';
  certification: 'not-certified';
}
export interface ViewerMotionBinding { contextId: string; targetId: string; ref: ViewerRef }
export interface ViewerPose {
  targetId: string;
  translation?: Vec3;
  rotation?: Quat;
  scale?: Vec3;
}
export interface ViewerPoseFrame { contextId: string; timeSeconds: number; poses: ViewerPose[] }
export const VIEWER_POSE_LIMITS = Object.freeze({
  durationSeconds: 3600,
  translation: 10000,
  scaleMin: 0.001,
  scaleMax: 100,
  quaternionNormTolerance: 1e-9,
});
export interface ViewerDisplayPose { ref: ViewerRef; translation: Vec3; rotationXYZW: Quat; scale: Vec3 }
export interface ViewerMotionState {
  basis: 'part-xyz-matches-rhyup';
  frame: ViewerPoseFrame;
  bindings: ViewerMotionBinding[];
  displayPoses: ViewerDisplayPose[];
}
export interface ViewerGeometryMotionBinding { contextId: string; targetId: string; ref: ViewerGeometryRef }
export interface ViewerGeometryDisplayPose {
  ref: ViewerGeometryRef; translation: Vec3; rotationXYZW: Quat; scale: Vec3;
}
export interface ViewerGeometryMotionState {
  basis: 'part-xyz-matches-rhyup';
  frame: ViewerPoseFrame;
  bindings: ViewerGeometryMotionBinding[];
  displayPoses: ViewerGeometryDisplayPose[];
}
export type ViewerNativeSceneSourceV0 =
  | { kind: 'native'; source: string;
      options: NativeLoadOptions | ViewerNativeCurveLoadOptions | ViewerNativeCurveLoadOptionsV1;
      basis: 'authored-xyz-matches-rhyup' }
  | { kind: 'document'; result: CadDocumentResult; options: BaroCadDocumentPrimitiveOptionsV2;
      bindings: BaroCadDocumentPrimitiveBindingV2[] };
export interface ViewerNativeSceneReplacementV0 {
  version: 0;
  source: ViewerNativeSceneSourceV0;
  display: {
    motion: { frame: ViewerPoseFrame; bindings: ViewerGeometryMotionBinding[];
      basis: 'part-xyz-matches-rhyup' } | null;
    visibleGeometry: ViewerGeometryRef[];
    camera: MeshCamera | null;
  };
}
export interface ViewerCurveRef { modelId: string; curveId: string }
export interface ViewerNativeCurveParameter extends ViewerCurveRef { t: number }
export interface ViewerNativeCurvePoint { ref: ViewerCurveRef; t: number; pointMM: Vec3 }
export interface ViewerNativeCurveMeasurement {
  first: ViewerNativeCurvePoint;
  second: ViewerNativeCurvePoint;
  distanceMM: number;
  metric: 'straight-chord';
  space: 'native-authored';
  certification: 'not-certified';
}
export interface ViewerNativeSurfaceCurveMeasurement {
  surface: ViewerNativeSurfacePoint;
  curve: ViewerNativeCurvePoint;
  distanceMM: number;
  metric: 'straight-line';
  space: 'native-authored';
  certification: 'not-certified';
}
export type ViewerNativePointInput =
  | ({ kind: 'surface' } & ViewerNativeSurfaceParameter)
  | ({ kind: 'curve' } & ViewerNativeCurveParameter);
export type ViewerNativePoint =
  | ({ kind: 'surface' } & ViewerNativeSurfacePoint)
  | ({ kind: 'curve' } & ViewerNativeCurvePoint);
export interface ViewerNativePointDistance {
  first: ViewerNativePoint;
  second: ViewerNativePoint;
  distanceMM: number;
  metric: 'straight-line';
  space: 'native-authored';
  certification: 'not-certified';
}
export interface ViewerNativePointProjection {
  point: ViewerNativePoint;
  displayPositionScene: Vec3;
  xCss: number;
  yCss: number;
  depthScene: number;
  approximate: true;
  occlusion: 'not-tested';
  documentBody: BaroCadDocumentPrimitiveBindingV2 | null;
}
export interface ViewerPick {
  ref: ViewerRef;
  triangleIndex: number;
  distanceScene: number;
  positionScene: Vec3;
  parameterUV: [number, number];
  approximate: true;
  ambiguous: boolean;
}
export interface ViewerBodyFilter {
  include?: readonly string[];
  exclude?: readonly string[];
}
export interface ViewerSurfacePickOptions {
  bodies?: ViewerBodyFilter;
}
export interface ViewerGeometryPoint { xCss: number; yCss: number }
export interface ViewerGeometryPickOptions {
  curveTolerancePx?: number;
  kinds?: Array<'surface' | 'curve'>;
  bodies?: ViewerBodyFilter;
}
export type ViewerGeometryPick =
  | ({ kind: 'surface' } & ViewerPick)
  | { kind: 'curve'; ref: ViewerCurveRef; segmentIndex: number;
      parameterInterval: [number, number]; parameterApprox: number;
      displayPositionScene: Vec3; nativePointMM: Vec3; depthScene: number;
      screenDistancePx: number; approximate: true; ambiguous: boolean };
export interface ViewerDocumentBody {
  ref: ViewerGeometryRef;
  binding: BaroCadDocumentPrimitiveBindingV2;
}
/** Current document revision is required so a saved caller selection cannot silently fit a replacement scene. */
export interface ViewerNativeDocumentFitInput {
  ref: ViewerGeometryRef;
  documentRevision: number;
}
/** An explicit set of visible bodies in one current CAD document. */
export interface ViewerNativeDocumentBodiesFitInput {
  refs: ViewerGeometryRef[];
  documentRevision: number;
}
export interface ViewerState {
  displayMeshes: ViewerDisplayMeshStateV0 | null;
  status: 'empty' | 'ready' | 'disposed';
  frame: 'right-handed-y-up';
  sourceUnit: 'mm';
  mmToSceneUnit: number;
  lighting: MeshLighting | null;
  camera: MeshCamera;
  surfaces: ViewerRef[];
  curves: ViewerCurveRef[];
  visibleGeometry: ViewerGeometryRef[];
  curveSampleVersion: 0 | 1 | 2 | 3 | null;
  uniformCurve: UniformCurvePreview | null;
  selectedUniformCurve: SelectedUniformCurvePreview | null;
  qualifiedFaceScene: QualifiedFaceSceneV0 | null;
  packets: ViewerPacket[];
  selected: ViewerRef | null;
  selectedGeometry: ViewerGeometryRef | null;
  native: BaroCadNativeResult | null;
  modelSet: BaroCadModelSetResult | null;
  document: CadDocumentResult | null;
  documentBodies: ViewerDocumentBody[];
  assembly: CadAssemblyResult | null;
  assemblyInstances: ViewerAssemblyInstanceBinding[];
  shell: ViewerShellState | null;
  measurement: ViewerNativeSurfaceMeasurement | null;
  motion: ViewerMotionState | null;
  geometryMotion: ViewerGeometryMotionState | null;
  curveMeasurement: ViewerNativeCurveMeasurement | null;
  surfaceCurveMeasurement: ViewerNativeSurfaceCurveMeasurement | null;
  nativeMeasurement: ViewerNativePointDistance | null;
  fluidFrame: ViewerFluidFrameV0 | null;
  clothFrame: ViewerClothFrameV0 | null;
  surfaceMaterial: ViewerSurfaceMaterial | null;
  surfaceMaterials: ViewerSurfaceMaterial[];
}

export type DisplayTransform = Pick<ViewerDisplayPose, 'translation' | 'rotationXYZW' | 'scale'>;

export type ViewerCurveEntry = { modelId: string } & (
  | { sampleVersion: 0; sample: AdaptiveCurveSamplingResult }
  | { sampleVersion: 1; sample: WideAdaptiveCurveSamplingResult }
  | { sampleVersion: 2; sample: UniformCurvePreview }
  | { sampleVersion: 3; sample: SelectedUniformCurvePreview });
