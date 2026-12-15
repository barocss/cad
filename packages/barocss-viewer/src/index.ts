import { prepareViewerDisplayMeshes, DISPLAY_MESH_LIMITS, DISPLAY_MESH_PRODUCTION_LIMITS } from './display-mesh.js';
import type { ViewerDisplayMeshInputV0, ViewerDisplayMeshStateV0 } from './display-mesh.js';
export { DISPLAY_MESH_LIMITS, DISPLAY_MESH_PRODUCTION_LIMITS };
export type { DisplayMeshBudgetProfile, ViewerDisplayMeshInputV0, ViewerDisplayMeshStateV0 } from './display-mesh.js';
import {
  cloneSectionPlane,
  isPointMMKeptBySectionPlane,
  parseSectionPlane,
  SECTION_PLANE_PICK_EPSILON_SCENE,
  sectionPlaneToSceneClip,
  type SceneClipPlane,
  type ViewerSectionPlaneInputV0,
  type ViewerSectionPlaneV0,
} from './section-plane.js';
export { isPointMMKeptBySectionPlane, parseSectionPlane, SECTION_PLANE_PICK_EPSILON_SCENE };
export type { ViewerSectionPlaneInputV0, ViewerSectionPlaneV0 };
import type { ViewerReviewSceneV1, ViewerReviewStateV1 } from './review-state.js';
export type { ViewerReviewSceneV1, ViewerReviewStateV1, ViewerMeasuredReviewStateV1 } from './review-state.js';
import { queryCadAssemblyInstancePoint } from '@barocss/cad';
import type { CadAssemblyResult, BooleanExtrusionFeatureGraphResult } from '@barocss/cad';
import { BaroCadLoadAbortError, loadBaroCadSource, parseBaroCadSource } from '@barocss/cad-interop/native';
import type { BaroCadLoadTransportOptions, BaroCadNativeResult } from '@barocss/cad-interop/native';
import { loadBaroCadDocument, prepareBaroCadDocumentPrimitiveNativeRefsV2 } from '@barocss/cad-interop/native';
import type { BaroCadDocumentPrimitiveBindingV2, BaroCadDocumentPrimitiveOptionsV2,
  CadDocumentResult } from '@barocss/cad-interop/native';
import { loadBaroCadModelSet, prepareBaroCadModelSetPrimitiveNativeRefsV2 } from '@barocss/cad-interop/native';
import type { BaroCadModelSetLoadOptions, BaroCadModelSetManifest,
  BaroCadModelSetResult } from '@barocss/cad-interop/native';
import { prepareMesh, validateMeshCamera, validatePreviewPacket, validateMeshMaterialBinding, prepareClothLayer,
  validateUniformCurvePreview, validateSelectedUniformCurvePreview, prepareMixedDepthFrame, resolveMixedDepthFrame,
  prepareQualifiedFaceScene, resolveQualifiedFaceScene, prepareBooleanShellBuffers } from '@barocss/gpu';
import type { MeshCamera, MeshLighting,
  PrimitiveSceneEntryV2, MeshMaterialBinding, ParticleLayerV0, ClothLayerV0,
  UniformCurvePreview, SelectedUniformCurvePreview, QualifiedFaceSceneV0, BooleanShellSceneInputV0 } from '@barocss/gpu';
import type { SurfaceAnalysisOptions } from '@barocss/gpu/viewer';
export type {
  SurfaceAnalysisAxis,
  SurfaceAnalysisMode,
  SurfaceAnalysisOptions,
  SurfaceAnalysisPullAxis,
  GpuRecommendedBackend,
  GpuAdapterLimitsSummary,
  GpuCapabilities,
  GpuCapabilityEnvironment,
  ProbeGpuCapabilitiesOptions,
} from '@barocss/gpu/viewer';
export { detectGpuCapabilities, probeGpuCapabilities } from '@barocss/gpu/viewer';
export type SurfaceAnalysisState = Required<SurfaceAnalysisOptions>;
import { Presenter, itemsOf, DEFAULT_LIGHTING } from './presenter.js';
import type { Drawing, DrawnItem } from './presenter.js';
import type { ViewerRenderBackend } from './fallback-presenter.js';

import { prepareViewerClothFrame } from './cloth-frame.js';
import { prepareMountedNativeSceneAppearance } from './mounted-native-scene-appearance.js';
import type { ViewerNativeSceneAppearanceInputV1 } from './native-scene-appearance.js';
import type { ViewerClothFrameV0 } from './cloth-frame.js';
export type { ViewerClothFrameV0 } from './cloth-frame.js';
import { prepareViewerAssembly } from './assembly.js';
import type { ViewerAssemblyLoadOptions, ViewerAssemblyInstanceBinding } from './assembly.js';
export type { ViewerAssemblyLoadOptions, ViewerAssemblyInstanceBinding } from './assembly.js';

import { prepareViewerShellGraph } from './shell-graph.js';
import type { ViewerShellLoadOptions, ViewerShellState } from './shell-graph.js';
export type { ViewerShellEntry, ViewerShellLoadOptions, ViewerShellState } from './shell-graph.js';
import { pickViewerShell } from './shell-pick.js';
import type { ViewerShellPick } from './shell-pick.js';
export type { ViewerShellPick } from './shell-pick.js';
import { prepareViewerMixedDepth } from './mixed-depth.js';
import type { ViewerMixedDepthInputV0, ViewerMixedDepthState } from './mixed-depth.js';
export type { ViewerMixedDepthInputV0, ViewerMixedDepthState } from './mixed-depth.js';
import { prepareViewerQualifiedFaces } from './qualified-faces.js';
import { qualifiedFaceAssetDisplayBounds, qualifiedFaceDisplayBounds } from './qualified-face-fit.js';
import type { ViewerQualifiedFaceFitInput } from './qualified-face-fit.js';
export type { ViewerQualifiedFaceFitInput } from './qualified-face-fit.js';
import type { ViewerQualifiedFaceInputV0 } from './qualified-faces.js';
export type { ViewerQualifiedFaceInputV0 } from './qualified-faces.js';
import { measureViewerQualifiedFacePoints } from './qualified-face-measurement.js';
import type { ViewerQualifiedFacePointInput, ViewerQualifiedFacePointDistance } from './qualified-face-measurement.js';
export type { ViewerQualifiedFacePointInput, ViewerQualifiedFacePoint, ViewerQualifiedFacePointDistance }
  from './qualified-face-measurement.js';
import { projectViewerQualifiedFacePoint } from './qualified-face-projection.js';
import type { ViewerQualifiedFacePointProjection } from './qualified-face-projection.js';
export type { ViewerQualifiedFacePointProjection } from './qualified-face-projection.js';
import { pickViewerQualifiedFace } from './qualified-face-pick.js';
import type { ViewerQualifiedFacePick } from './qualified-face-pick.js';
export type { ViewerQualifiedFacePick } from './qualified-face-pick.js';
import { sampleViewerQualifiedFace } from './qualified-face-native-sample.js';
import type { ViewerQualifiedFaceNativeSample } from './qualified-face-native-sample.js';
export type { ViewerQualifiedFaceNativeSample } from './qualified-face-native-sample.js';

export { VIEWER_POSE_LIMITS } from './viewer-types.js';
export type {
  ViewerAssemblyPointQuery, ViewerAssemblyPoint, ViewerAssemblyPointDistance,
  ViewerDeviceEvent, ViewerOptions, ViewerLightingCapabilities,
  ViewerPointerControlOptions, ViewerPointerControls,
  ViewerKeyboardControlOptions, ViewerKeyboardControls,
  NativeLoadOptions, ViewerNativeCurveLoadOptions, ViewerNativeCurveLoadOptionsV1,
  ViewerRef, ViewerSurfaceMaterial, ViewerQualifiedFaceAppearanceHandoffResult,
  ViewerGeometryRef, ViewerPacket, ViewerFluidFrameV0,
  ViewerNativeSurfaceParameter, ViewerNativeSurfacePoint, ViewerNativeSurfaceMeasurement,
  ViewerMotionBinding, ViewerPose, ViewerPoseFrame, ViewerDisplayPose, ViewerMotionState,
  ViewerGeometryMotionBinding, ViewerGeometryDisplayPose, ViewerGeometryMotionState,
  ViewerNativeSceneSourceV0, ViewerNativeSceneReplacementV0,
  ViewerCurveRef, ViewerNativeCurveParameter, ViewerNativeCurvePoint,
  ViewerNativeCurveMeasurement, ViewerNativeSurfaceCurveMeasurement,
  ViewerNativePointInput, ViewerNativePoint, ViewerNativePointDistance, ViewerNativePointProjection,
  ViewerPick, ViewerBodyFilter, ViewerSurfacePickOptions, ViewerGeometryPoint, ViewerGeometryPickOptions, ViewerGeometryPick,
  ViewerDocumentBody, ViewerNativeDocumentFitInput, ViewerNativeDocumentBodiesFitInput, ViewerState,
} from './viewer-types.js';
import type {
  Vec3, ReadVec3, PreparedReviewCandidate, ViewerCurveEntry,
  ViewerAssemblyPointQuery, ViewerAssemblyPoint, ViewerAssemblyPointDistance,
  ViewerOptions, ViewerLightingCapabilities,
  ViewerPointerControlOptions, ViewerPointerControls,
  ViewerKeyboardControlOptions, ViewerKeyboardControls,
  NativeLoadOptions, ViewerNativeCurveLoadOptions, ViewerNativeCurveLoadOptionsV1,
  ViewerRef, ViewerSurfaceMaterial, ViewerQualifiedFaceAppearanceHandoffResult,
  ViewerGeometryRef, ViewerPacket, ViewerFluidFrameV0,
  ViewerNativeSurfaceParameter, ViewerNativeSurfaceMeasurement,
  ViewerMotionBinding, ViewerPoseFrame, ViewerMotionState,
  ViewerGeometryMotionBinding, ViewerGeometryDisplayPose, ViewerGeometryMotionState,
  ViewerNativeSceneReplacementV0,
  ViewerNativeCurveParameter,
  ViewerNativeCurveMeasurement, ViewerNativeSurfaceCurveMeasurement,
  ViewerNativePointInput, ViewerNativePointDistance, ViewerNativePointProjection,
  ViewerPick, ViewerSurfacePickOptions, ViewerGeometryPoint, ViewerGeometryPickOptions, ViewerGeometryPick,
  ViewerDocumentBody, ViewerNativeDocumentFitInput, ViewerNativeDocumentBodiesFitInput, ViewerState,
} from './viewer-types.js';
import {
  check, sameRef, sameGeometryRef, geometryKey,
  subtract,
  displayVertex, surfacePose, curvePose, viewerCurveId,
  isGpuCurveSample, isWideGpuCurveSample, cameraForBounds, fittedCamera, sphereItem,
} from './viewer-math.js';
import {
  PALETTE, SELECTED_COLOR, INITIAL_CAMERA, ID, MODEL_ID,
  ownRecord, denseArray, parseMotionFrame, parseLighting, parseViewerOptions,
  parseNativeOptions, parseAssemblyNativeOptions, parseRef, parseGeometryRef,
  parseNativePointInput,
  parseGeometryMotionBindings,
} from './viewer-parse.js';
import { prepareViewerFluidFrame } from './viewer-fluid.js';
import { attachViewerKeyboardControls, attachViewerPointerControls } from './viewer-controls.js';
import {
  SIX_DOF_AXIS_NAMES,
  SIX_DOF_RAW_AXIS_CLAMP,
  computeDragZoomFactor,
  computePivotOrbitCamera,
  computeSixDofCameraStep,
  computeSurfaceStoppedZoomCamera,
  createDefaultSixDofConfig,
  extractMeshCamera,
  mapSixDofMotion,
  mergeSixDofConfig,
  recenterOrthographicCameraDepth,
  resetSixDofAxes,
  resolveTracedPivot,
  restoreDefaultSixDofConfig,
  type PivotOrbitOptions,
  type SixDofAxisBinding,
  type SixDofAxisMap,
  type SixDofAxisName,
  type SixDofCameraStepContext,
  type SixDofCameraStepResult,
  type SixDofMotionVector,
  type SixDofNavigationConfig,
  type SixDofNavigationConfigPatch,
  type SurfaceStoppedZoomOptions,
  type SurfaceStoppedZoomResult,
  type TracedPivotResolution,
  type ViewerPivotIndicatorState,
  type ViewerPivotSource,
  type ViewerSceneBounds,
} from './viewer-navigation.js';
import {
  HID_USAGE_MULTI_AXIS_CONTROLLER,
  HID_USAGE_PAGE_GENERIC_DESKTOP,
  OPEN_AXIS_DEFAULT_URL,
  SIX_DOF_HID_VENDOR_IDS,
  WEB_HID_DEFAULT_FULL_SCALE,
  createOpenAxisBridgeAdapter,
  createSixDofNavigationController,
  createWebHidSixDofAdapter,
  isEligibleSixDofHidDevice,
  parseOpenAxisMessage,
  parseSixDofHidReport,
  validateOpenAxisUrl,
  type OpenAxisBridgeAdapter,
  type OpenAxisBridgeOptions,
  type ParsedHidReportResult,
  type SixDofConnectedDeviceInfo,
  type SixDofInputFrame,
  type SixDofNavigationController,
  type SixDofNavigationControllerOptions,
  type SixDofNavigationHost,
  type WebHidCollectionLike,
  type WebHidConnectionEventLike,
  type WebHidDeviceLike,
  type WebHidInputReportEventLike,
  type WebHidNavigatorLike,
  type WebHidSixDofAdapter,
  type WebHidSixDofAdapterOptions,
  type WebSocketLike,
} from './six-dof-input.js';
import { pickViewerGeometry, pickViewerSurface } from './viewer-picking.js';
import {
  evaluateNativePointInModel,
  measureNativeCurvePair,
  measureNativePointPair,
  measureNativeSurfaceCurvePair,
  measureNativeSurfacePair,
  projectNativePointToScreen,
} from './viewer-native-measurement.js';
import { prepareGeometryMotionState, prepareSurfaceMotionState } from './viewer-motion.js';
import {
  computeNativeDocumentBodyBounds,
  computeOrbitCamera,
  computePanCamera,
  computeZoomCamera,
} from './viewer-camera.js';
import { prepareViewerMeasuredReviewCandidate, prepareViewerReviewCandidate } from './viewer-review.js';

/** One canvas and one BaroCSS GPU scene backend. The caller retains canvas ownership. */
export class Viewer {
  /** What is drawn: nothing yet, a scene of surfaces and curves (qualified: with materials and layers), a Shell, mixed depth or qualified Faces. */
  private drawn: 'none' | 'mesh' | 'qualified' | 'shell' | 'mixed' | 'faces' | 'display' = 'none';
  private displayMeshes: ViewerDisplayMeshStateV0 | null = null;
  private packets: ViewerPacket[] = [];
  private curves: ViewerCurveEntry[] = [];
  private native: BaroCadNativeResult | null = null;
  private uniformCurve: UniformCurvePreview | null = null;
  private selectedUniformCurve: SelectedUniformCurvePreview | null = null;
  private mixedDepth: ViewerMixedDepthState | null = null;
  private qualifiedFaceScene: QualifiedFaceSceneV0 | null = null;
  private nativeReplacement = false;
  private appearanceDocument: CadDocumentResult | null = null;
  private acceptedLighting: MeshLighting | null = null;
  private sectionPlane: ViewerSectionPlaneV0 | null = null;
  private modelSet: BaroCadModelSetResult | null = null;
  private document: CadDocumentResult | null = null;
  private documentBodies: ViewerDocumentBody[] = [];
  private shell: ViewerShellState | null = null;
  private assembly: CadAssemblyResult | null = null;
  private assemblyInstances: ViewerAssemblyInstanceBinding[] = [];
  private hiddenGeometry: ViewerGeometryRef[] = [];
  private measurement: ViewerNativeSurfaceMeasurement | null = null;
  private curveMeasurement: ViewerNativeCurveMeasurement | null = null;
  private surfaceCurveMeasurement: ViewerNativeSurfaceCurveMeasurement | null = null;
  private nativeMeasurement: ViewerNativePointDistance | null = null;
  private fluidFrame: ViewerFluidFrameV0 | null = null;
  private particleLayer: ParticleLayerV0 | null = null;
  private clothFrame: ViewerClothFrameV0 | null = null;
  private clothLayer: ClothLayerV0 | null = null;
  private surfaceMaterials: ViewerSurfaceMaterial[] = [];
  private camera: MeshCamera = validateMeshCamera(INITIAL_CAMERA);
  private selected: ViewerRef | null = null;
  private selectedGeometry: ViewerGeometryRef | null = null;
  private motion: ViewerMotionState | null = null;
  private geometryMotion: ViewerGeometryMotionState | null = null;
  private sceneRequest = 0;
  private disposed = false;
  constructor(private readonly canvas: HTMLCanvasElement, private options: ViewerOptions,
    private readonly presenter: Presenter) {
    check(typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement, 'Viewer requires an HTMLCanvasElement');
    this.dimensions(canvas.width, canvas.height);
  }
  /** Active render backend selected for this viewer (`'webgpu'`, `'webgl2'`, or `'2d-canvas'`). */
  getBackend(): ViewerRenderBackend {
    return this.presenter.backend;
  }
  private live(): void { check(!this.disposed, 'Viewer is disposed'); }
  private gpuLive(): void { this.live(); }
  private nativeScope(): void {
    check(!this.displayMeshes, 'Display meshes have no native Surface/UV authority');
    check(!this.shell, 'This native operation is unavailable in native Shell mode');
    check(!this.qualifiedFaceScene, 'Unqualified native inspection is unavailable for independent qualified Face sources');
  }
  private primitiveScope(): void {
    this.nativeScope(); check(!this.mixedDepth, 'This primitive operation is unavailable in mixed depth mode');
  }
  private effectiveLighting(lighting: MeshLighting | null = this.acceptedLighting): MeshLighting | null {
    return lighting ?? this.options.lighting ?? null;
  }
  private sectionClipScene(plane: ViewerSectionPlaneV0 | null = this.sectionPlane): SceneClipPlane | null {
    return sectionPlaneToSceneClip(plane, this.options.mmToSceneUnit);
  }
  private show(items: DrawnItem[], camera: MeshCamera, translate?: ReadVec3,
    lighting: MeshLighting | null = this.acceptedLighting,
    clipPlane: SceneClipPlane | null = this.sectionClipScene()): void {
    const drawing: Drawing = { items, camera, lighting: this.effectiveLighting(lighting),
      background: this.options.background, mmToScene: this.options.mmToSceneUnit,
      ...(translate ? { translate } : {}), ...(clipPlane !== null ? { clipPlane } : {}) };
    try { this.presenter.show(drawing); }
    catch (error) {
      // Presenter can retire old meshes before throwing. A display-origin handoff
      // cannot continue to claim a live frame after that non-atomic failure.
      if (this.displayMeshes) {
        try { this.dispose(); } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Display handoff and disposal failed');
        }
      }
      throw error;
    }
  }
  /** The current scene again with some of its layers or materials changed. */
  private redrawScene(change: { particleLayer?: ParticleLayerV0 | null; clothLayer?: ClothLayerV0 | null;
    surfaceMaterials?: ViewerSurfaceMaterial[] }): void {
    this.present(this.packets, this.curves, this.camera, this.selected, this.motion, this.selectedGeometry,
      this.geometryMotion, undefined, this.hiddenGeometry,
      change.particleLayer !== undefined ? change.particleLayer : this.particleLayer,
      change.surfaceMaterials ?? this.surfaceMaterials,
      change.clothLayer !== undefined ? change.clothLayer : this.clothLayer);
  }
  /** A Shell scene: its faces and edges. */
  private showShell(scene: BooleanShellSceneInputV0, camera: MeshCamera): void {
    this.show(scene.entries.flatMap((entry): DrawnItem[] => {
      const b = prepareBooleanShellBuffers(entry.native, { mmToSceneUnit: this.options.mmToSceneUnit, translate: [0, 0, 0] });
      return [{ kind: 'triangles', positions: b.positions, normals: b.normals, indices: b.indices, color: entry.color as Vec3 },
        ...(entry.edges ? [{ kind: 'lines' as const, positions: b.edgePositions, indices: b.edgeIndices, color: entry.edges.color as Vec3 }] : [])];
    }), camera, undefined, this.acceptedLighting, null);
    this.displayMeshes = null;
  }
  /** Mixed depth: the native Surface and the authored Sphere (tessellated). */
  private showMixed(frame: ReturnType<typeof prepareMixedDepthFrame>): void {
    const { execution, mesh } = resolveMixedDepthFrame(frame), sphere = execution.scene.objects[0];
    this.show([{ kind: 'triangles', positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, color: frame.surface.color as Vec3 },
      sphereItem(sphere.translate as Vec3, sphere.radius, sphere.color as Vec3)], frame.camera, undefined, null, null);
    this.displayMeshes = null;
  }
  /** Qualified Faces: one mesh each. */
  private showFaces(scene: QualifiedFaceSceneV0): void {
    const { meshes } = resolveQualifiedFaceScene(scene);
    this.show(meshes.map((mesh, i): DrawnItem => ({ kind: 'triangles', positions: mesh.positions, normals: mesh.normals,
      indices: mesh.indices, color: scene.assets[i].color as Vec3 })), scene.camera, undefined, null, null);
    this.displayMeshes = null;
  }
  private dimensions(width: number, height: number): void {
    check(Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1
      && width <= 4096 && height <= 4096 && width * height <= 4194304, 'Canvas dimensions exceed limits');
  }
  private gpuOptions(camera = this.camera, authoredLighting: MeshLighting | null = this.acceptedLighting) {
    const lighting = this.effectiveLighting(authoredLighting);
    return { mmToSceneUnit: this.options.mmToSceneUnit, translate: [0, 0, 0] as Vec3,
      background: this.options.background, camera,
      ...(lighting ? { lighting } : {}) };
  }
  private gpuEntries(packets: ViewerPacket[], selected: ViewerRef | null, motion: ViewerMotionState | null,
    geometryMotion: ViewerGeometryMotionState | null, paletteInventory: ViewerGeometryRef[] | null = null) {
    return packets.map((entry, index) => {
      const ref = { modelId: entry.modelId, surfaceId: entry.packet.surfaceId };
      const pose = surfacePose(ref, motion, geometryMotion);
      const colorIndex = paletteInventory ? paletteInventory.findIndex(value =>
        sameGeometryRef(value, { kind: 'surface', ...ref })) : index;
      check(colorIndex >= 0, 'Native appearance Surface is absent from the current palette inventory');
      return { packet: entry.packet,
        color: sameRef(ref, selected) ? SELECTED_COLOR : PALETTE[colorIndex],
        ...(pose ? { transform: { translation: pose.translation,
          rotationXYZW: pose.rotationXYZW, scale: pose.scale } } : {}) };
    });
  }
  private geometryRefs(): ViewerGeometryRef[] {
    return [...this.packets.map(entry => ({ kind: 'surface' as const,
      modelId: entry.modelId, surfaceId: entry.packet.surfaceId })),
    ...this.curves.map(entry => ({ kind: 'curve' as const,
      modelId: entry.modelId, curveId: viewerCurveId(entry) }))];
  }
  private visible(ref: ViewerGeometryRef): boolean {
    return !this.hiddenGeometry.some(hidden => sameGeometryRef(hidden, ref));
  }
  private present(allPackets: ViewerPacket[], allCurves: ViewerCurveEntry[], camera: MeshCamera, selected: ViewerRef | null,
    motion: ViewerMotionState | null, geometrySelection: ViewerGeometryRef | null = this.selectedGeometry,
    geometryMotion: ViewerGeometryMotionState | null = this.geometryMotion,
    qualified = this.modelSet !== null || this.document !== null || this.assembly !== null || this.uniformCurve !== null
      || this.selectedUniformCurve !== null || this.nativeReplacement,
    hiddenGeometry = this.hiddenGeometry,
    particleLayer: ParticleLayerV0 | null = this.particleLayer,
    surfaceMaterials: ViewerSurfaceMaterial[] = this.surfaceMaterials,
    clothLayer: ClothLayerV0 | null = this.clothLayer,
    lighting: MeshLighting | null = this.acceptedLighting,
    sectionPlane: ViewerSectionPlaneV0 | null = this.sectionPlane): void {
    this.gpuLive();
    const packets = allPackets.filter(entry => !hiddenGeometry.some(hidden => sameGeometryRef(hidden,
      { kind: 'surface', modelId: entry.modelId, surfaceId: entry.packet.surfaceId })));
    const curves = allCurves.filter(entry => !hiddenGeometry.some(hidden => sameGeometryRef(hidden,
      { kind: 'curve', modelId: entry.modelId, curveId: viewerCurveId(entry) })));
    check(!clothLayer || (qualified && packets.length === 1 && curves.length === 0),
      'Active cloth requires one visible qualified native Surface');
    const paletteInventory = this.appearanceDocument !== null && this.appearanceDocument === this.document
      && allPackets === this.packets && allCurves === this.curves ? this.geometryRefs() : null;
    const surfaces = this.gpuEntries(packets, selected, motion, geometryMotion, paletteInventory);
    check(qualified || curves.every(entry => entry.sampleVersion === 0 || entry.sampleVersion === 1),
      'Uniform Curve requires a qualified GPU scene');
    const entries = [
      ...surfaces.map((entry, index): PrimitiveSceneEntryV2 => ({
        kind: 'surface', ...entry,
        ref: { modelId: packets[index].modelId, geometryId: packets[index].packet.surfaceId },
      })),
      ...curves.map((entry, index): PrimitiveSceneEntryV2 => {
        const ref = { modelId: entry.modelId, geometryId: viewerCurveId(entry) };
        const pose = curvePose({ modelId: entry.modelId, curveId: ref.geometryId }, geometryMotion);
        const colorIndex = paletteInventory ? paletteInventory.findIndex(value => sameGeometryRef(value,
          { kind: 'curve', modelId: ref.modelId, curveId: ref.geometryId })) : packets.length + index;
        check(colorIndex >= 0, 'Native appearance Curve is absent from the current palette inventory');
        return { kind: 'curve', sampleVersion: entry.sampleVersion, sample: entry.sample,
          basis: 'authored-xyz-matches-rhyup', ref,
          color: geometrySelection?.kind === 'curve' && geometrySelection.modelId === ref.modelId
            && geometrySelection.curveId === ref.geometryId
            ? SELECTED_COLOR : PALETTE[colorIndex % PALETTE.length],
          ...(pose ? { transform: { translation: pose.translation,
            rotationXYZW: pose.rotationXYZW, scale: pose.scale } } : {}) } as PrimitiveSceneEntryV2;
      }),
    ];
    const materials = qualified ? surfaceMaterials.map(value => ({ ref: {
      modelId: value.ref.modelId, geometryId: value.ref.surfaceId }, binding: value.binding })) : [];
    this.show(itemsOf(entries, materials, qualified ? particleLayer : null, qualified ? clothLayer : null), camera,
      undefined, lighting, this.sectionClipScene(sectionPlane));
    this.displayMeshes = null;
    this.drawn = qualified || packets.length + curves.length === 0 ? 'qualified' : 'mesh';
  }
  private validatedPackets(input: unknown, allowEmpty = false, qualified = false,
    initialPoses: ViewerGeometryMotionState | null = null, deferDisplayValidation = false): ViewerPacket[] {
    check(Array.isArray(input) && Object.getPrototypeOf(input) === Array.prototype
      && input.length >= (allowEmpty ? 0 : 1) && input.length <= 4
      && Reflect.ownKeys(input).length === input.length + 1,
    'Viewer requires a dense bounded Surface array');
    const result: ViewerPacket[] = [], identities = new Set<string>(), surfaceIds = new Set<string>();
    let vertices = 0, indices = 0;
    for (let i = 0; i < input.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
      check(descriptor && descriptor.enumerable && 'value' in descriptor, 'Surface entry must be data');
      const value = ownRecord(descriptor.value, ['modelId', 'packet'], 'Surface entry');
      check(typeof value.modelId === 'string' && MODEL_ID.test(value.modelId), 'modelId must be a bounded ASCII identifier');
      const packet = validatePreviewPacket(value.packet);
      const identity = `${value.modelId}\0${packet.surfaceId}`;
      check(!identities.has(identity), 'Duplicate surface reference'); identities.add(identity);
      check(qualified || !surfaceIds.has(packet.surfaceId), 'GPU scene requires distinct original surface IDs');
      surfaceIds.add(packet.surfaceId);
      vertices += packet.positions.length / 3; indices += packet.indices.length;
      check(vertices <= 4096 && indices <= 24576, 'Viewer geometry exceeds total limits');
      if (!deferDisplayValidation) {
        const pose = surfacePose({ modelId: value.modelId, surfaceId: packet.surfaceId }, null, initialPoses);
        if (pose) {
          for (let offset = 0; offset < packet.positions.length; offset += 3) {
            const displayed = displayVertex(packet.positions.slice(offset, offset + 3) as Vec3,
              pose, this.options.mmToSceneUnit);
            check(displayed.every(value => Number.isFinite(value) && Math.abs(value) <= 1000),
              'Transformed assembly Surface exceeds GPU scene bounds');
          }
        } else prepareMesh(packet, { ...this.gpuOptions(), color: PALETTE[i] });
      }
      result.push({ modelId: value.modelId, packet });
    }
    return result;
  }
  private accept(input: unknown, native: BaroCadNativeResult | null, curves: ViewerCurveEntry[] = [],
    modelSet: BaroCadModelSetResult | null = null, document: CadDocumentResult | null = null,
    documentBodies: ViewerDocumentBody[] = []): void {
    const qualified = modelSet !== null || document !== null;
    const packets = this.validatedPackets(input, curves.length > 0, qualified);
    check(curves.every(entry => entry.sampleVersion === curves[0].sampleVersion),
      'Viewer requires one Curve sample version per native scene');
    check(packets.length + curves.length >= 1 && packets.length + curves.length <= 4,
      'Viewer requires 1..4 total display objects');
    const camera = fittedCamera(packets, curves, this.options.mmToSceneUnit, this.canvas.width, this.canvas.height);
    this.present(packets, curves, camera, null, null, null, null, qualified, [], null, [], null, this.acceptedLighting, null);
    this.packets = packets; this.curves = curves; this.camera = camera; this.shell = null; this.uniformCurve = null; this.selectedUniformCurve = null; this.mixedDepth = null; this.qualifiedFaceScene = null;
    this.sectionPlane = null;
    this.nativeReplacement = false; this.appearanceDocument = null;
    this.selected = null; this.selectedGeometry = null; this.native = native; this.modelSet = modelSet;
    this.document = document; this.documentBodies = documentBodies;
    this.assembly = null; this.assemblyInstances = [];
    this.hiddenGeometry = [];
    this.measurement = null; this.motion = null; this.geometryMotion = null; this.curveMeasurement = null;
    this.surfaceCurveMeasurement = null; this.nativeMeasurement = null;
    this.fluidFrame = null; this.particleLayer = null; this.surfaceMaterials = [];
    this.clothFrame = null; this.clothLayer = null;
  }
  private admitNative(native: BaroCadNativeResult,
    options: NativeLoadOptions | ViewerNativeCurveLoadOptions | ViewerNativeCurveLoadOptionsV1): void {
    check(native.source.length > 0 && native.source.length <= 65536, 'Native source length exceeds limits');
    check(native.model.objects.length <= 64, 'Native model exceeds object limit');
    const expectedVersion = 'curveDisplay' in options
      ? ('version' in options.curveDisplay ? 1 : 0) : null;
    check(native.curves.every(curve => curve.sample.report.dto.version === expectedVersion),
      'Native Curve sample version differs from requested display profile');
    this.accept(native.surfaces.map(surface => ({ modelId: native.model.name, packet: surface.packet })), native,
      native.curves.map((curve): ViewerCurveEntry => {
        if (isGpuCurveSample(curve.sample)) return { modelId: native.model.name,
          sampleVersion: 0, sample: curve.sample };
        check(isWideGpuCurveSample(curve.sample), 'Viewer requires Curve sample v0 or v1');
        return { modelId: native.model.name, sampleVersion: 1, sample: curve.sample };
      }));
  }
  /** Render-only Worker triangles. No native Surface, UV, or certified measurement authority. */
  loadDisplayMeshes(input: ViewerDisplayMeshInputV0): void {
    this.gpuLive();
    const candidate = prepareViewerDisplayMeshes(input, this.options.mmToSceneUnit);
    const bounds = candidate.boundsScene;
    const camera = cameraForBounds(bounds.min, bounds.max, this.canvas.width, this.canvas.height);
    this.showDisplayMeshes(candidate, camera);
    this.camera = camera; this.drawn = 'display'; this.sceneRequest++;
    this.packets = []; this.curves = []; this.native = null; this.modelSet = null;
    this.document = null; this.documentBodies = []; this.assembly = null; this.assemblyInstances = [];
    this.shell = null; this.uniformCurve = null; this.selectedUniformCurve = null;
    this.mixedDepth = null; this.qualifiedFaceScene = null; this.nativeReplacement = false; this.appearanceDocument = null;
    this.selected = null; this.selectedGeometry = null; this.hiddenGeometry = [];
    this.measurement = null; this.motion = null; this.geometryMotion = null; this.curveMeasurement = null;
    this.surfaceCurveMeasurement = null; this.nativeMeasurement = null;
    this.fluidFrame = null; this.particleLayer = null; this.surfaceMaterials = [];
    this.clothFrame = null; this.clothLayer = null; this.acceptedLighting = null; this.sectionPlane = null;
  }
  private showDisplayMeshes(scene: ViewerDisplayMeshStateV0, camera: MeshCamera): void {
    try {
      this.show(scene.bodies.map((body, index): DrawnItem => ({ kind: 'triangles',
        positions: body.positions, normals: body.normals, indices: body.indices,
        color: PALETTE[index], mm: true, name: body.bodyId })), camera, undefined, null, null);
    } catch (error) {
      // New candidate is never adopted. Presenter has no rollback contract, so
      // terminal disposal is explicit rather than reporting the old frame ready.
      try { this.dispose(); } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Display presentation and disposal failed');
      }
      throw error;
    }
    this.displayMeshes = scene;
  }
  loadMixedDepthScene(input: ViewerMixedDepthInputV0): void {
    this.gpuLive();
    const candidate = prepareViewerMixedDepth(input, this.options.mmToSceneUnit);
    this.acceptedLighting = null;
    this.showMixed(candidate.frame); this.drawn = 'mixed';
    this.mixedDepth = candidate; this.camera = candidate.frame.camera; this.qualifiedFaceScene = null;
    this.acceptedLighting = null;
    this.packets = [{ modelId: candidate.frame.surface.ref.modelId, packet: candidate.frame.surface.packet }];
    this.curves = []; this.native = null; this.modelSet = null; this.document = null; this.documentBodies = [];
    this.uniformCurve = null; this.selectedUniformCurve = null; this.nativeReplacement = false; this.appearanceDocument = null;
    this.assembly = null; this.assemblyInstances = []; this.shell = null;
    this.selected = null; this.selectedGeometry = null; this.hiddenGeometry = [];
    this.motion = null; this.geometryMotion = null; this.measurement = null; this.curveMeasurement = null;
    this.surfaceCurveMeasurement = null; this.nativeMeasurement = null;
    this.surfaceMaterials = []; this.fluidFrame = null; this.particleLayer = null; this.clothFrame = null; this.clothLayer = null;
    this.sectionPlane = null;
    this.sceneRequest++;
  }
  loadQualifiedFaceScene(input: ViewerQualifiedFaceInputV0): void {
    this.gpuLive();
    const candidate = prepareViewerQualifiedFaces(input, this.options.mmToSceneUnit, this.options.background);
    this.acceptedLighting = null;
    this.showFaces(candidate); this.drawn = 'faces';
    this.qualifiedFaceScene = candidate; this.camera = candidate.camera;
    this.acceptedLighting = null;
    this.packets = []; this.curves = []; this.native = null; this.document = null; this.documentBodies = [];
    this.modelSet = null; this.assembly = null; this.assemblyInstances = []; this.shell = null;
    this.uniformCurve = null; this.selectedUniformCurve = null; this.mixedDepth = null; this.nativeReplacement = false; this.appearanceDocument = null;
    this.selected = null; this.selectedGeometry = null; this.hiddenGeometry = []; this.motion = null; this.geometryMotion = null;
    this.measurement = null; this.curveMeasurement = null; this.surfaceCurveMeasurement = null; this.nativeMeasurement = null;
    this.surfaceMaterials = []; this.fluidFrame = null; this.particleLayer = null; this.clothFrame = null; this.clothLayer = null;
    this.sectionPlane = null;
    this.sceneRequest++;
  }
  measureQualifiedFacePoints(first: ViewerQualifiedFacePointInput,
    second: ViewerQualifiedFacePointInput): ViewerQualifiedFacePointDistance {
    this.live(); check(this.qualifiedFaceScene, 'Viewer has no current qualified Face scene');
    return measureViewerQualifiedFacePoints(this.qualifiedFaceScene, first, second);
  }
  projectQualifiedFacePoint(input: ViewerQualifiedFacePointInput): ViewerQualifiedFacePointProjection | null {
    this.gpuLive();
    check(this.qualifiedFaceScene, 'Viewer has no current qualified Face scene');
    const rect = this.canvas.getBoundingClientRect();
    return projectViewerQualifiedFacePoint(this.qualifiedFaceScene, input,
      this.canvas.width, this.canvas.height, rect.width, rect.height);
  }
  pickQualifiedFace(point: ViewerGeometryPoint): ViewerQualifiedFacePick | null {
    this.gpuLive();
    check(this.qualifiedFaceScene, 'Viewer has no current qualified Face scene');
    const rect = this.canvas.getBoundingClientRect();
    return pickViewerQualifiedFace(this.qualifiedFaceScene, point,
      this.canvas.width, this.canvas.height, rect.width, rect.height);
  }
  sampleQualifiedFace(point: ViewerGeometryPoint): ViewerQualifiedFaceNativeSample | null {
    this.gpuLive();
    check(this.qualifiedFaceScene, 'Viewer has no current qualified Face scene');
    const rect = this.canvas.getBoundingClientRect();
    return sampleViewerQualifiedFace(this.qualifiedFaceScene, point,
      this.canvas.width, this.canvas.height, rect.width, rect.height);
  }
  replaceNativeScene(input: ViewerNativeSceneReplacementV0): void {
    this.gpuLive();
    const envelope = ownRecord(input, ['version', 'source', 'display'], 'Native scene replacement');
    check(envelope.version === 0, 'Only native scene replacement version0 is supported');
    const display = ownRecord(envelope.display, ['motion', 'visibleGeometry', 'camera'], 'Native scene display');
    check(envelope.source !== null && typeof envelope.source === 'object'
      && Object.getPrototypeOf(envelope.source) === Object.prototype, 'Native scene source must be plain data');
    const kind = Object.getOwnPropertyDescriptor(envelope.source, 'kind');
    check(kind && kind.enumerable && 'value' in kind, 'Native scene source.kind must be own data');
    let native: BaroCadNativeResult | null = null, document: CadDocumentResult | null = null;
    let packets: ViewerPacket[] = [];
    const curves: ViewerCurveEntry[] = [], documentBodies: ViewerDocumentBody[] = [];
    if (kind.value === 'native') {
      const source = ownRecord(envelope.source, ['kind', 'source', 'options', 'basis'], 'Native scene source');
      check(source.basis === 'authored-xyz-matches-rhyup', 'Native source basis must explicitly match Viewer Y-up/mm');
      check(typeof source.source === 'string' && source.source.length > 0 && source.source.length <= 65536
        && new TextEncoder().encode(source.source).length <= 65536, 'Native source exceeds65536bytes/code units');
      const options = parseNativeOptions(source.options);
      native = parseBaroCadSource(source.source, { ...options, unitsPerMillimeter: 1 });
      const expectedVersion = 'curveDisplay' in options ? ('version' in options.curveDisplay ? 1 : 0) : null;
      check(native.model.objects.length <= 64 && native.curves.every(entry =>
        entry.sample.report.dto.version === expectedVersion), 'Native source differs from Viewer sampling profile');
      packets = native.surfaces.map(entry => ({ modelId: native!.model.name, packet: entry.packet }));
      for (const entry of native.curves) {
        if (isGpuCurveSample(entry.sample)) curves.push({ modelId: native.model.name, sampleVersion: 0, sample: entry.sample });
        else {
          check(isWideGpuCurveSample(entry.sample), 'Native scene requires Curve sample0 or1');
          curves.push({ modelId: native.model.name, sampleVersion: 1, sample: entry.sample });
        }
      }
    } else {
      check(kind.value === 'document', 'Native scene source must be native or document');
      const source = ownRecord(envelope.source, ['kind', 'result', 'options', 'bindings'], 'Document scene source');
      check(source.options !== null && typeof source.options === 'object'
        && Object.getPrototypeOf(source.options) === Object.prototype, 'Document scene options must be plain data');
      const options = ownRecord(source.options, Object.hasOwn(source.options, 'bodyIds')
        ? ['native', 'basis', 'bodyIds'] : ['native', 'basis'], 'Document scene options');
      check(options.basis === 'authored-xyz-matches-rhyup', 'Document source basis must explicitly match Viewer Y-up/mm');
      check(options.native !== null && typeof options.native === 'object'
        && Object.getPrototypeOf(options.native) === Object.prototype, 'Document native options must be plain data');
      const nativeFields = ownRecord(options.native, Reflect.ownKeys(options.native) as string[], 'Document native options');
      const { unitsPerMillimeter, ...profile } = nativeFields;
      check(unitsPerMillimeter === 1, 'Document native unitsPerMillimeter must be1');
      const nativeOptions = parseNativeOptions(profile);
      let bodyIds: string[] | undefined;
      if (Object.hasOwn(options, 'bodyIds')) {
        check(Array.isArray(options.bodyIds) && options.bodyIds.length >= 1 && options.bodyIds.length <= 4,
          'Document scene bodyIds requires1..4 entries');
        bodyIds = denseArray(options.bodyIds, options.bodyIds.length, 'Document scene bodyIds').map(value => {
          check(typeof value === 'string', 'Document scene bodyId must be a string'); return value;
        });
        check(new Set(bodyIds).size === bodyIds.length, 'Duplicate document scene bodyId');
      }
      check(Array.isArray(source.bindings) && source.bindings.length >= 1 && source.bindings.length <= 4,
        'Document scene requires1..4 expected bindings');
      const bindingFields = ['documentId', 'documentRevision', 'nativeFrame', 'bodyId', 'assetId',
        'assetRevision', 'sourceFrame', 'modelId', 'geometryKind', 'geometryId'];
      const expected = denseArray(source.bindings, source.bindings.length, 'Document scene bindings')
        .map(value => ownRecord(value, bindingFields, 'Document scene binding'));
      check(new Set(expected.map(value => value.bodyId)).size === expected.length, 'Duplicate document scene binding bodyId');
      const projected = prepareBaroCadDocumentPrimitiveNativeRefsV2(source.result as CadDocumentResult,
        { native: { ...nativeOptions, unitsPerMillimeter: 1 }, basis: 'authored-xyz-matches-rhyup',
          ...(bodyIds ? { bodyIds } : {}) });
      check(projected.length === expected.length && projected.every(entry => expected.some(pin =>
        bindingFields.every(key => Object.is(pin[key], entry.binding[key as keyof BaroCadDocumentPrimitiveBindingV2])))),
      'Document scene bindings differ from rebuilt current original authority');
      document = structuredClone(source.result) as CadDocumentResult;
      for (const entry of projected) {
        const modelId = entry.ref.modelId, geometryId = entry.ref.geometryId;
        if (entry.kind === 'surface') {
          packets.push({ modelId, packet: entry.packet });
          documentBodies.push({ ref: { kind: 'surface', modelId, surfaceId: geometryId }, binding: entry.binding });
        } else {
          curves.push(entry.sampleVersion === 1 ? { modelId, sampleVersion: 1, sample: entry.sample }
            : { modelId, sampleVersion: 0, sample: entry.sample });
          documentBodies.push({ ref: { kind: 'curve', modelId, curveId: geometryId }, binding: entry.binding });
        }
      }
    }
    check(packets.length + curves.length >= 1 && packets.length + curves.length <= 4,
      'Native scene requires1..4 admitted objects');
    check(curves.every(entry => entry.sampleVersion === curves[0].sampleVersion), 'Native scene requires one Curve sample version');
    let curvePoints = 0, curveSegments = 0;
    for (const entry of curves) {
      check(entry.sampleVersion === 0 || entry.sampleVersion === 1, 'Native scene requires adaptive Curve sample0 or1');
      const count = entry.sample.pointsMM.length;
      check(count >= 2 && count <= (entry.sampleVersion === 1 ? 4097 : 1025), 'Native scene Curve exceeds sample capacity');
      curvePoints += count; curveSegments += count - 1;
    }
    check(curvePoints <= 16388 && curveSegments <= 16384, 'Native scene exceeds qualified GPU Curve totals');
    packets = this.validatedPackets(packets, curves.length > 0, true, null, true);
    const inventory: ViewerGeometryRef[] = [
      ...packets.map(entry => ({ kind: 'surface' as const, modelId: entry.modelId, surfaceId: entry.packet.surfaceId })),
      ...curves.map(entry => ({ kind: 'curve' as const, modelId: entry.modelId, curveId: viewerCurveId(entry) }))
    ].map(parseGeometryRef);
    let geometryMotion: ViewerGeometryMotionState | null = null;
    if (display.motion !== null) {
      const motion = ownRecord(display.motion, ['frame', 'bindings', 'basis'], 'Native scene motion');
      check(motion.basis === 'part-xyz-matches-rhyup', 'Native scene motion basis must explicitly match Viewer Y-up/mm');
      const frame = parseMotionFrame(motion.frame);
      const bindings = parseGeometryMotionBindings(motion.bindings, frame, packets, curves);
      const poses = new Map(frame.poses.map(pose => [pose.targetId, pose]));
      const displayPoses: ViewerGeometryDisplayPose[] = bindings.map(binding => {
        const pose = poses.get(binding.targetId)!;
        return { ref: binding.ref, translation: pose.translation ?? [0, 0, 0],
          rotationXYZW: pose.rotation ?? [0, 0, 0, 1], scale: pose.scale ?? [1, 1, 1] };
      });
      geometryMotion = { basis: 'part-xyz-matches-rhyup', frame, bindings, displayPoses };
    }
    const withinBounds = (point: Vec3): void => check(point.every(value => Number.isFinite(value)
      && Math.abs(value) <= 1000), 'Posed native scene exceeds GPU scene bounds');
    for (const entry of packets) {
      const pose = surfacePose({ modelId: entry.modelId, surfaceId: entry.packet.surfaceId }, null, geometryMotion);
      for (let offset = 0; offset < entry.packet.positions.length; offset += 3)
        withinBounds(displayVertex(entry.packet.positions.slice(offset, offset + 3) as Vec3, pose, this.options.mmToSceneUnit));
    }
    for (const entry of curves) {
      const pose = curvePose({ modelId: entry.modelId, curveId: viewerCurveId(entry) }, geometryMotion);
      for (const point of entry.sample.pointsMM) withinBounds(displayVertex(point as Vec3, pose, this.options.mmToSceneUnit));
    }
    check(Array.isArray(display.visibleGeometry) && display.visibleGeometry.length <= 4,
      'Native scene visibility requires0..4 references');
    const visible = denseArray(display.visibleGeometry, display.visibleGeometry.length, 'Native scene visibility').map(parseGeometryRef);
    check(new Set(visible.map(geometryKey)).size === visible.length
      && visible.every(ref => inventory.some(value => sameGeometryRef(ref, value))),
    'Native scene visibility must be a unique admitted subset');
    const hidden = inventory.filter(ref => !visible.some(value => sameGeometryRef(value, ref)));
    let camera: MeshCamera;
    if (display.camera === null) {
      check(visible.length > 0, 'Native scene auto-fit requires visible geometry');
      camera = fittedCamera(packets.filter(entry => visible.some(ref => sameGeometryRef(ref,
        { kind: 'surface', modelId: entry.modelId, surfaceId: entry.packet.surfaceId }))),
      curves.filter(entry => visible.some(ref => sameGeometryRef(ref,
        { kind: 'curve', modelId: entry.modelId, curveId: viewerCurveId(entry) }))),
      this.options.mmToSceneUnit, this.canvas.width, this.canvas.height, null, geometryMotion);
    } else camera = validateMeshCamera(display.camera);
    this.present(packets, curves, camera, null, null, null, geometryMotion, true, hidden, null, [], null);
    this.packets = packets; this.curves = curves; this.camera = camera; this.native = native;
    this.document = document; this.documentBodies = documentBodies; this.hiddenGeometry = hidden;
    this.geometryMotion = geometryMotion; this.motion = null; this.selected = null; this.selectedGeometry = null;
    this.uniformCurve = null; this.selectedUniformCurve = null; this.mixedDepth = null; this.qualifiedFaceScene = null; this.modelSet = null; this.assembly = null; this.assemblyInstances = []; this.shell = null;
    this.measurement = null; this.curveMeasurement = null; this.surfaceCurveMeasurement = null; this.nativeMeasurement = null;
    this.surfaceMaterials = []; this.fluidFrame = null; this.particleLayer = null; this.clothFrame = null; this.clothLayer = null;
    this.nativeReplacement = true;
    this.appearanceDocument = null;
    this.sceneRequest++;
  }
  /** The first scene of a Viewer: a complete qualified native document and its appearance. */
  loadNativeSceneAppearance(input: ViewerNativeSceneAppearanceInputV1): void {
    this.gpuLive(); check(this.drawn === 'none', 'Initial native appearance requires a Viewer that has drawn nothing');
    this.drawAppearance(prepareMountedNativeSceneAppearance(input,
      { mmToSceneUnit: this.options.mmToSceneUnit, background: this.options.background }));
  }
  /** One complete frame update on an already accepted qualified scene. */
  replaceNativeSceneAppearance(input: ViewerNativeSceneAppearanceInputV1): void {
    this.gpuLive(); check(this.drawn === 'qualified', 'Native appearance requires an already drawn qualified scene');
    this.drawAppearance(prepareMountedNativeSceneAppearance(input,
      { mmToSceneUnit: this.options.mmToSceneUnit, background: this.options.background }));
  }
  /**
   * Replace the current qualified Faces with a native appearance. 'dispose-remount' draws it; 'atomic' (a
   * swap the old renderers could not do either) is refused before anything changes.
   */
  handoffQualifiedFaceToNativeSceneAppearance(input: ViewerNativeSceneAppearanceInputV1,
    mode: 'atomic' | 'dispose-remount'): ViewerQualifiedFaceAppearanceHandoffResult {
    this.gpuLive();
    check(this.drawn === 'faces' && this.qualifiedFaceScene !== null,
      'Native appearance handoff requires the current qualified Faces');
    if (mode !== 'dispose-remount') return Object.freeze({ ok: false, stage: 'preflight',
      error: new Error('Atomic Face-to-appearance handoff is unsupported; use dispose-remount') });
    const previousScene = this.qualifiedFaceScene;
    let candidate: ReturnType<typeof prepareMountedNativeSceneAppearance>;
    try {
      candidate = prepareMountedNativeSceneAppearance(input,
        { mmToSceneUnit: this.options.mmToSceneUnit, background: this.options.background });
    } catch (error) { return Object.freeze({ ok: false, stage: 'preflight', error: error instanceof Error ? error : new Error(String(error)) }); }
    this.drawAppearance(candidate);
    return Object.freeze({ ok: true, stage: 'ready', previousScene });
  }
  private drawAppearance(candidate: ReturnType<typeof prepareMountedNativeSceneAppearance>): void {
    const frame = candidate.prepared.prepared.frame;
    this.acceptedLighting = candidate.lighting;
    this.show(itemsOf(frame.scene.entries, frame.materials), frame.options.camera ?? candidate.prepared.display.camera, frame.options.translate);
    this.drawn = 'qualified';
    this.adoptNativeSceneAppearance(candidate);
  }
  private adoptNativeSceneAppearance(candidate: ReturnType<typeof prepareMountedNativeSceneAppearance>): void {
    this.packets = candidate.packets; this.curves = candidate.curves;
    this.document = candidate.prepared.source.result; this.documentBodies = candidate.documentBodies;
    this.hiddenGeometry = candidate.hiddenGeometry; this.geometryMotion = candidate.prepared.display.motion;
    this.camera = candidate.prepared.display.camera; this.surfaceMaterials = candidate.surfaceMaterials;
    this.acceptedLighting = candidate.lighting; this.appearanceDocument = this.document;
    this.native = null; this.modelSet = null; this.assembly = null; this.assemblyInstances = []; this.shell = null;
    this.uniformCurve = null; this.selectedUniformCurve = null; this.mixedDepth = null; this.qualifiedFaceScene = null;
    this.motion = null; this.selected = null; this.selectedGeometry = null;
    this.measurement = null; this.curveMeasurement = null; this.surfaceCurveMeasurement = null; this.nativeMeasurement = null;
    this.fluidFrame = null; this.particleLayer = null; this.clothFrame = null; this.clothLayer = null;
    this.nativeReplacement = true; this.sceneRequest++;
  }
  loadUniformCurvePreview(input: UniformCurvePreview,
    options: { basis: 'authored-xyz-matches-rhyup' }): void {
    this.gpuLive();
    const request = ownRecord(options, ['basis'], 'Uniform Curve options');
    check(request.basis === 'authored-xyz-matches-rhyup',
      'Uniform Curve authored XYZ/mm basis must explicitly match Viewer Y-up/mm');
    const uniformCurve = validateUniformCurvePreview(input);
    const modelId = uniformCurve.model.name, curveId = uniformCurve.model.objects[0].id;
    check(MODEL_ID.test(modelId) && ID.test(curveId), 'Uniform Curve original IDs exceed Viewer identity profile');
    for (const point of uniformCurve.pointsMM) {
      check(point.every(value => Number.isFinite(value * this.options.mmToSceneUnit)
        && Math.abs(value * this.options.mmToSceneUnit) <= 1000), 'Uniform Curve exceeds GPU scene bounds');
    }
    const curves: ViewerCurveEntry[] = [{ modelId, sampleVersion: 2, sample: uniformCurve }];
    const camera = fittedCamera([], curves, this.options.mmToSceneUnit, this.canvas.width, this.canvas.height);
    this.present([], curves, camera, null, null, null, null, true, [], null, [], null, this.acceptedLighting, null);
    this.packets = []; this.curves = curves; this.camera = camera; this.uniformCurve = uniformCurve; this.selectedUniformCurve = null; this.mixedDepth = null; this.qualifiedFaceScene = null;
    this.sectionPlane = null;
    this.nativeReplacement = false; this.appearanceDocument = null;
    this.native = null; this.modelSet = null; this.document = null; this.documentBodies = [];
    this.assembly = null; this.assemblyInstances = []; this.shell = null;
    this.selected = null; this.selectedGeometry = null; this.hiddenGeometry = [];
    this.measurement = null; this.curveMeasurement = null; this.surfaceCurveMeasurement = null;
    this.nativeMeasurement = null; this.motion = null; this.geometryMotion = null;
    this.fluidFrame = null; this.particleLayer = null; this.surfaceMaterials = [];
    this.clothFrame = null; this.clothLayer = null;
    this.sceneRequest++;
  }
  loadSelectedUniformCurvePreview(input: SelectedUniformCurvePreview,
    options: { basis: 'authored-xyz-matches-rhyup' }): void {
    this.gpuLive();
    const request = ownRecord(options, ['basis'], 'Selected uniform Curve options');
    check(request.basis === 'authored-xyz-matches-rhyup',
      'Selected uniform Curve authored XYZ/mm basis must explicitly match Viewer Y-up/mm');
    const selectedUniformCurve = validateSelectedUniformCurvePreview(input);
    const modelId = selectedUniformCurve.model.name, curveId = selectedUniformCurve.curveId;
    const identity = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
    check(identity.test(modelId) && identity.test(curveId), 'Selected uniform Curve original IDs exceed Viewer ASCII1..64 profile');
    for (const point of selectedUniformCurve.pointsMM) {
      check(point.every(value => Number.isFinite(value * this.options.mmToSceneUnit)
        && Math.abs(value * this.options.mmToSceneUnit) <= 1000), 'Selected uniform Curve exceeds GPU scene bounds');
    }
    const curves: ViewerCurveEntry[] = [{ modelId, sampleVersion: 3, sample: selectedUniformCurve }];
    const camera = fittedCamera([], curves, this.options.mmToSceneUnit, this.canvas.width, this.canvas.height);
    this.present([], curves, camera, null, null, null, null, true, [], null, [], null, this.acceptedLighting, null);
    this.packets = []; this.curves = curves; this.camera = camera; this.selectedUniformCurve = selectedUniformCurve; this.mixedDepth = null; this.qualifiedFaceScene = null;
    this.sectionPlane = null;
    this.uniformCurve = null; this.nativeReplacement = false; this.appearanceDocument = null;
    this.native = null; this.modelSet = null; this.document = null; this.documentBodies = [];
    this.assembly = null; this.assemblyInstances = []; this.shell = null;
    this.selected = null; this.selectedGeometry = null; this.hiddenGeometry = [];
    this.measurement = null; this.curveMeasurement = null; this.surfaceCurveMeasurement = null;
    this.nativeMeasurement = null; this.motion = null; this.geometryMotion = null;
    this.fluidFrame = null; this.particleLayer = null; this.surfaceMaterials = [];
    this.clothFrame = null; this.clothLayer = null;
    this.sceneRequest++;
  }
  loadShellGraph(input: BooleanExtrusionFeatureGraphResult, options: ViewerShellLoadOptions): void {
    this.gpuLive();
    const candidate = prepareViewerShellGraph(input, options, this.options.mmToSceneUnit);
    const bounds = candidate.boundsScene;
    const camera = bounds ? cameraForBounds(bounds.min, bounds.max, this.canvas.width, this.canvas.height) : this.camera;
    this.showShell(candidate.scene, camera); this.drawn = 'shell';
    this.shell = candidate; this.camera = camera; this.uniformCurve = null; this.selectedUniformCurve = null; this.mixedDepth = null; this.qualifiedFaceScene = null; this.nativeReplacement = false; this.appearanceDocument = null;
    this.packets = []; this.curves = []; this.native = null; this.modelSet = null;
    this.document = null; this.documentBodies = []; this.assembly = null; this.assemblyInstances = [];
    this.selected = null; this.selectedGeometry = null; this.hiddenGeometry = [];
    this.measurement = null; this.curveMeasurement = null; this.surfaceCurveMeasurement = null;
    this.nativeMeasurement = null; this.motion = null; this.geometryMotion = null;
    this.fluidFrame = null; this.particleLayer = null; this.clothFrame = null; this.clothLayer = null;
    this.surfaceMaterials = []; this.sectionPlane = null; this.sceneRequest++;
  }
  loadAssembly(input: CadAssemblyResult, options: ViewerAssemblyLoadOptions): void {
    this.gpuLive();
    const request = ownRecord(options, ['native', 'basis', 'instanceIds'], 'Assembly options');
    check(request.basis === 'authored-xyz-matches-rhyup',
      'Assembly authored XYZ/mm basis must explicitly match Viewer Y-up/mm');
    const nativeOptions = parseAssemblyNativeOptions(request.native);
    const candidate = prepareViewerAssembly(input, request.instanceIds,
      { ...nativeOptions, unitsPerMillimeter: 1 });
    const packets = this.validatedPackets(candidate.packets, candidate.curves.length > 0,
      true, candidate.geometryMotion);
    const curves = candidate.curves;
    check(packets.length + curves.length >= 1 && packets.length + curves.length <= 4,
      'Assembly requires 1..4 total display objects');
    check(curves.every(entry => entry.sampleVersion === curves[0].sampleVersion),
      'Assembly requires one Curve sample version');
    for (const entry of curves) {
      const pose = curvePose({ modelId: entry.modelId, curveId: viewerCurveId(entry) }, candidate.geometryMotion);
      for (const point of entry.sample.pointsMM) {
        const displayed = displayVertex(point as Vec3, pose, this.options.mmToSceneUnit);
        check(displayed.every(value => Number.isFinite(value) && Math.abs(value) <= 1000),
          'Transformed assembly Curve exceeds GPU scene bounds');
      }
    }
    const camera = fittedCamera(packets, curves, this.options.mmToSceneUnit,
      this.canvas.width, this.canvas.height, null, candidate.geometryMotion);
    this.present(packets, curves, camera, null, null, null, candidate.geometryMotion,
      true, [], null, [], null, this.acceptedLighting, null);
    this.packets = packets; this.curves = curves; this.camera = camera; this.shell = null; this.uniformCurve = null; this.selectedUniformCurve = null; this.mixedDepth = null; this.qualifiedFaceScene = null;
    this.sectionPlane = null;
    this.nativeReplacement = false; this.appearanceDocument = null;
    this.native = null; this.modelSet = null; this.document = null; this.documentBodies = [];
    this.assembly = candidate.assembly; this.assemblyInstances = candidate.instances;
    this.selected = null; this.selectedGeometry = null; this.hiddenGeometry = [];
    this.motion = null; this.geometryMotion = candidate.geometryMotion;
    this.measurement = null; this.curveMeasurement = null;
    this.surfaceCurveMeasurement = null; this.nativeMeasurement = null;
    this.fluidFrame = null; this.particleLayer = null; this.surfaceMaterials = [];
    this.clothFrame = null; this.clothLayer = null;
    this.sceneRequest++;
  }
  queryAssemblyInstancePoint(input: ViewerAssemblyPointQuery): ViewerAssemblyPoint {
    this.live(); this.primitiveScope(); check(this.assembly, 'Viewer has no accepted assembly');
    const query = ownRecord(input,
      ['assemblyId', 'assemblyRevision', 'instanceId', 'reference', 'query'], 'Assembly point query');
    check(this.assemblyInstances.some(value => value.instanceId === query.instanceId),
      'Assembly point must reference an admitted instance');
    return queryCadAssemblyInstancePoint(this.assembly, input);
  }
  /** Evaluate both points against the current assembly without changing Viewer state. */
  measureAssemblyPoints(firstInput: ViewerAssemblyPointQuery,
    secondInput: ViewerAssemblyPointQuery): ViewerAssemblyPointDistance {
    const first = this.queryAssemblyInstancePoint(firstInput);
    const second = this.queryAssemblyInstancePoint(secondInput);
    const distanceMM = Math.hypot(...subtract(first.assemblyPointMM, second.assemblyPointMM));
    check(Number.isFinite(distanceMM), 'Assembly point distance is not finite');
    return structuredClone({ first, second, distanceMM, metric: 'straight-line',
      space: 'assembly-space-xyz', certification: 'not-certified' });
  }
  loadNative(source: string, input: NativeLoadOptions | ViewerNativeCurveLoadOptions
    | ViewerNativeCurveLoadOptionsV1): void {
    this.gpuLive();
    check(typeof source === 'string' && source.length > 0 && source.length <= 65536, 'Native source length exceeds limits');
    const options = parseNativeOptions(input);
    this.admitNative(parseBaroCadSource(source, { ...options, unitsPerMillimeter: 1 }), options);
    this.sceneRequest++;
  }
  loadModelSet(input: BaroCadModelSetResult): void {
    this.gpuLive();
    const projected = prepareBaroCadModelSetPrimitiveNativeRefsV2(input);
    const modelSet = structuredClone(input);
    const packets: ViewerPacket[] = [];
    const curves: ViewerCurveEntry[] = [];
    for (const entry of projected) {
      if (entry.kind === 'surface') {
        packets.push({ modelId: entry.ref.modelId, packet: entry.packet });
      } else if (entry.sampleVersion === 1) {
        curves.push({ modelId: entry.ref.modelId, sampleVersion: 1, sample: entry.sample });
      } else {
        curves.push({ modelId: entry.ref.modelId, sampleVersion: 0, sample: entry.sample });
      }
    }
    this.accept(packets, null, curves, modelSet);
    this.sceneRequest++;
  }
  async loadModelSetUrls(manifest: BaroCadModelSetManifest,
    options: BaroCadModelSetLoadOptions = {}): Promise<void> {
    this.gpuLive();
    const request = ++this.sceneRequest;
    const modelSet = await loadBaroCadModelSet(manifest, options);
    this.gpuLive();
    if (request !== this.sceneRequest) throw new BaroCadLoadAbortError();
    this.loadModelSet(modelSet);
  }
  loadDocument(input: CadDocumentResult, options: BaroCadDocumentPrimitiveOptionsV2): void {
    this.gpuLive();
    this.admitDocument(input, options);
    this.sceneRequest++;
  }
  private admitDocument(input: CadDocumentResult, options: BaroCadDocumentPrimitiveOptionsV2): void {
    const projected = prepareBaroCadDocumentPrimitiveNativeRefsV2(input, options);
    const document = structuredClone(input);
    const packets: ViewerPacket[] = [];
    const curves: ViewerCurveEntry[] = [];
    const documentBodies: ViewerDocumentBody[] = [];
    for (const entry of projected) {
      const modelId = entry.ref.modelId;
      const geometryId = entry.ref.geometryId;
      if (entry.kind === 'surface') {
        packets.push({ modelId, packet: entry.packet });
        documentBodies.push({ ref: { kind: 'surface', modelId, surfaceId: geometryId },
          binding: entry.binding });
      } else {
        curves.push(entry.sampleVersion === 1
          ? { modelId, sampleVersion: 1, sample: entry.sample }
          : { modelId, sampleVersion: 0, sample: entry.sample });
        documentBodies.push({ ref: { kind: 'curve', modelId, curveId: geometryId },
          binding: entry.binding });
      }
    }
    this.accept(packets, null, curves, null, document, documentBodies);
  }
  async loadDocumentUrl(url: string, options: BaroCadDocumentPrimitiveOptionsV2,
    transport: BaroCadLoadTransportOptions = {}): Promise<void> {
    this.gpuLive();
    const request = ++this.sceneRequest;
    const document = await loadBaroCadDocument(url, transport);
    this.gpuLive();
    if (request !== this.sceneRequest) throw new BaroCadLoadAbortError();
    this.admitDocument(document, options);
  }
  async loadNativeUrl(url: string, input: NativeLoadOptions | ViewerNativeCurveLoadOptions
    | ViewerNativeCurveLoadOptionsV1, transport: BaroCadLoadTransportOptions = {}): Promise<void> {
    this.gpuLive();
    const options = parseNativeOptions(input);
    const request = ++this.sceneRequest;
    const native = await loadBaroCadSource(url, { ...options, unitsPerMillimeter: 1 }, transport);
    this.gpuLive();
    if (request !== this.sceneRequest) throw new BaroCadLoadAbortError();
    this.admitNative(native, options);
  }
  setPackets(input: ViewerPacket[]): void { this.gpuLive(); this.accept(input, null); this.sceneRequest++; }
  clear(): void {
    this.gpuLive();
    this.present([], [], this.camera, null, null, null, null, false, [], null, [], null, this.acceptedLighting, null);
    this.packets = []; this.curves = []; this.native = null; this.modelSet = null; this.shell = null; this.uniformCurve = null; this.selectedUniformCurve = null; this.mixedDepth = null; this.qualifiedFaceScene = null;
    this.sectionPlane = null;
    this.nativeReplacement = false; this.appearanceDocument = null;
    this.document = null; this.documentBodies = [];
    this.assembly = null; this.assemblyInstances = [];
    this.hiddenGeometry = [];
    this.selected = null; this.selectedGeometry = null;
    this.measurement = null; this.curveMeasurement = null;
    this.surfaceCurveMeasurement = null; this.nativeMeasurement = null;
    this.motion = null; this.geometryMotion = null;
    this.fluidFrame = null; this.particleLayer = null; this.surfaceMaterials = [];
    this.clothFrame = null; this.clothLayer = null;
    this.sceneRequest++;
  }
  setClothFrame(input: ViewerClothFrameV0 | null): void {
    this.gpuLive();
    check(!this.qualifiedFaceScene, 'Qualified Faces do not support simulation layers');
    check(!this.mixedDepth, 'Mixed depth does not support simulation layers');
    if (this.shell) {
      check(input === null, 'Native Shell mode does not support simulation layers'); return; }
   
    if (input === null) {
      if (!this.clothFrame) return;
      check(this.drawn === 'qualified', 'Cloth layer requires a qualified GPU scene');
      this.redrawScene({ clothLayer: null });
      this.clothFrame = null; this.clothLayer = null;
      return;
    }
    check(this.modelSet !== null || this.document !== null,
      'Cloth layer requires a qualified native scene');
    check(this.packets.length === 1 && this.curves.length === 0 &&
      this.visible({ kind: 'surface', modelId: this.packets[0].modelId,
        surfaceId: this.packets[0].packet.surfaceId }),
    'Cloth layer requires one visible native Surface and no Curves');
    check(this.drawn === 'qualified', 'Cloth layer requires a qualified GPU scene');
    const candidate = prepareViewerClothFrame(input, this.options.mmToSceneUnit, this.clothFrame);
    if (candidate.unchanged) return;
    // The layer's own admission: finite, non-degenerate triangles that survive Float32.
    prepareClothLayer(candidate.layer, this.clothLayer);
    this.redrawScene({ clothLayer: candidate.layer });
    this.clothFrame = candidate.frame; this.clothLayer = candidate.layer;
  }
  setFluidFrame(input: ViewerFluidFrameV0 | null): void {
    this.gpuLive();
    check(!this.qualifiedFaceScene, 'Qualified Faces do not support simulation layers');
    check(!this.mixedDepth, 'Mixed depth does not support simulation layers');
    if (this.shell) {
      check(input === null, 'Native Shell mode does not support simulation layers'); return; }
   
    if (input === null) {
      if (!this.fluidFrame) return;
      check(this.drawn === 'qualified', 'Fluid layer requires a qualified GPU scene');
      this.redrawScene({ particleLayer: null });
      this.fluidFrame = null; this.particleLayer = null;
      return;
    }
    check(this.modelSet !== null || this.document !== null,
      'Fluid layer requires a qualified native scene');
    check(this.packets.length === 1 && this.curves.length === 0 &&
      this.visible({ kind: 'surface', modelId: this.packets[0].modelId,
        surfaceId: this.packets[0].packet.surfaceId }),
    'Fluid layer requires one visible native Surface and no Curves');
    check(this.drawn === 'qualified', 'Fluid layer requires a qualified GPU scene');
    const prepared = prepareViewerFluidFrame(input, this.options.mmToSceneUnit, this.fluidFrame);
    this.redrawScene({ particleLayer: prepared.layer });
    this.fluidFrame = prepared.frame;
    this.particleLayer = prepared.layer;
  }
  setSurfaceMaterial(inputRef: ViewerRef, binding: MeshMaterialBinding | null): void {
    this.gpuLive(); this.primitiveScope();
   
    const ref = parseRef(inputRef);
    check(this.modelSet !== null || this.document !== null,
      'Surface material requires a qualified native scene');
    check(this.packets.length >= 1 && this.packets.length + this.curves.length <= 4 &&
      this.packets.some(entry => sameRef(ref,
        { modelId: entry.modelId, surfaceId: entry.packet.surfaceId })) &&
      this.visible({ kind: 'surface', ...ref }),
    'Surface material requires a visible qualified native Surface in a scene of 1..4 objects');
    check(!sameRef(ref, this.selected), 'Clear Surface selection before binding material');
    check(this.drawn === 'qualified', 'Surface material requires a qualified GPU scene');
    const accepted = binding === null ? null : validateMeshMaterialBinding(binding);
    const others = this.surfaceMaterials.filter(item => !sameRef(item.ref, ref));
    const materials = this.packets.flatMap(entry => {
      const surface = { modelId: entry.modelId, surfaceId: entry.packet.surfaceId };
      const material = sameRef(surface, ref) ? accepted : others.find(item => sameRef(item.ref, surface))?.binding ?? null;
      return material ? [{ ref: surface, binding: material }] : [];
    });
    this.redrawScene({ surfaceMaterials: materials });
    this.surfaceMaterials = materials;
  }
  private nativeModel(modelId: string): BaroCadNativeResult['model'] | null {
    if (this.mixedDepth) return this.mixedDepth.native.model.name === modelId ? this.mixedDepth.native.model : null;
    if (this.selectedUniformCurve) return this.selectedUniformCurve.model.name === modelId
      ? this.selectedUniformCurve.model : null;
    if (this.uniformCurve) return this.uniformCurve.model.name === modelId ? this.uniformCurve.model : null;
    if (this.assembly) {
      const binding = this.assemblyInstances.find(value => value.ref.modelId === modelId);
      const document = this.assembly.documents.find(value =>
        value.document.documentId === binding?.reference.documentId);
      return document?.compiledAssets.find(value => value.assetId === binding?.reference.assetId)?.model ?? null;
    }
    if (this.document) {
      const body = this.documentBodies.find(value => value.ref.modelId === modelId);
      return body ? this.document.compiledAssets.find(asset =>
        asset.assetId === body.binding.assetId)?.model ?? null : null;
    }
    if (this.modelSet) return this.modelSet.entries.find(entry =>
      entry.aliasId.replaceAll('-', '.') === modelId)?.result.model ?? null;
    return this.native?.model.name === modelId ? this.native.model : null;
  }
  measureNativeSurfacePoints(firstInput: ViewerNativeSurfaceParameter,
    secondInput: ViewerNativeSurfaceParameter): ViewerNativeSurfaceMeasurement {
    this.live(); this.nativeScope(); check(!this.assembly, 'Use revision-pinned queryAssemblyInstancePoint for assembly inspection');
    const { result, latest } = measureNativeSurfacePair(firstInput, secondInput, id => this.nativeModel(id));
    this.measurement = result;
    this.nativeMeasurement = latest;
    return structuredClone(result);
  }
  applyMotionFrame(input: ViewerPoseFrame, inputBindings: ViewerMotionBinding[],
    inputOptions: { basis: 'part-xyz-matches-rhyup' }): void {
    this.gpuLive(); this.primitiveScope(); check(!this.assembly, 'Assembly authored poses cannot be overridden or reset'); check(this.packets.length > 0, 'Viewer has no surfaces');
    const motion = prepareSurfaceMotionState(input, inputBindings, inputOptions, this.packets, this.options.mmToSceneUnit);
    this.present(this.packets, this.curves, this.camera, this.selected, motion, this.selectedGeometry, null);
    this.motion = motion;
    this.geometryMotion = null;
  }
  applyGeometryMotionFrame(input: ViewerPoseFrame, inputBindings: ViewerGeometryMotionBinding[],
    inputOptions: { basis: 'part-xyz-matches-rhyup' }): void {
    this.gpuLive(); this.primitiveScope(); check(!this.assembly, 'Assembly authored poses cannot be overridden or reset'); check(this.packets.length + this.curves.length > 0, 'Viewer has no geometry');
    const geometryMotion = prepareGeometryMotionState(input, inputBindings, inputOptions, this.packets, this.curves, this.options.mmToSceneUnit);
    this.present(this.packets, this.curves, this.camera, this.selected, null,
      this.selectedGeometry, geometryMotion);
    this.motion = null;
    this.geometryMotion = geometryMotion;
  }
  resetMotion(): void {
    this.gpuLive(); this.primitiveScope(); check(!this.assembly, 'Assembly authored poses cannot be overridden or reset');
    if (this.motion || this.geometryMotion) this.present(this.packets, this.curves, this.camera,
      this.selected, null, this.selectedGeometry, null);
    this.motion = null;
    this.geometryMotion = null;
  }
  measureNativeCurvePoints(firstInput: ViewerNativeCurveParameter,
    secondInput: ViewerNativeCurveParameter): ViewerNativeCurveMeasurement {
    this.live(); this.nativeScope(); check(!this.assembly, 'Use revision-pinned queryAssemblyInstancePoint for assembly inspection');
    const { result, latest } = measureNativeCurvePair(firstInput, secondInput, id => this.nativeModel(id));
    this.curveMeasurement = result;
    this.nativeMeasurement = latest;
    return structuredClone(result);
  }
  measureNativeSurfaceCurvePoints(surfaceInput: ViewerNativeSurfaceParameter,
    curveInput: ViewerNativeCurveParameter): ViewerNativeSurfaceCurveMeasurement {
    this.live(); this.nativeScope(); check(!this.assembly, 'Use revision-pinned queryAssemblyInstancePoint for assembly inspection');
    const { result, latest } = measureNativeSurfaceCurvePair(surfaceInput, curveInput, id => this.nativeModel(id));
    this.surfaceCurveMeasurement = result;
    this.nativeMeasurement = latest;
    return structuredClone(result);
  }
  measureNativePoints(firstInput: ViewerNativePointInput,
    secondInput: ViewerNativePointInput): ViewerNativePointDistance {
    this.live(); this.nativeScope(); check(!this.assembly, 'Use revision-pinned queryAssemblyInstancePoint for assembly inspection');
    const result = measureNativePointPair(firstInput, secondInput, id => this.nativeModel(id));
    this.nativeMeasurement = result;
    return structuredClone(result);
  }
  projectNativePoint(input: ViewerNativePointInput): ViewerNativePointProjection | null {
    this.gpuLive(); this.primitiveScope(); check(!this.assembly, 'Use revision-pinned queryAssemblyInstancePoint for assembly inspection');
    const parsed = parseNativePointInput(input);
    const ref: ViewerGeometryRef = parsed.kind === 'surface'
      ? { kind: 'surface', modelId: parsed.modelId, surfaceId: parsed.surfaceId }
      : { kind: 'curve', modelId: parsed.modelId, curveId: parsed.curveId };
    check(this.geometryRefs().some(value => sameGeometryRef(value, ref))
      && (this.visible(ref) || this.uniformCurve !== null || this.selectedUniformCurve !== null),
      'Native point must reference visible displayed geometry');
    const model = this.nativeModel(parsed.modelId);
    check(model, 'Native point has no accepted model');
    const point = evaluateNativePointInModel(parsed, model);
    if ((this.uniformCurve || this.selectedUniformCurve) && !this.visible(ref)) return null;
    const pose = parsed.kind === 'surface'
      ? surfacePose({ modelId: parsed.modelId, surfaceId: parsed.surfaceId }, this.motion, this.geometryMotion)
      : curvePose({ modelId: parsed.modelId, curveId: parsed.curveId }, this.geometryMotion);
    const documentBody = this.documentBodies.find(body => sameGeometryRef(body.ref, ref))?.binding ?? null;
    return projectNativePointToScreen(
      point, pose, this.options.mmToSceneUnit, this.camera, this.canvas, documentBody, this.sectionClipScene(),
    );
  }
  setVisibleGeometry(input: ViewerGeometryRef[]): void {
    this.gpuLive(); this.primitiveScope();
    check(Array.isArray(input) && input.length <= 4, 'Visible geometry requires 0..4 references');
    const requested = denseArray(input, input.length, 'Visible geometry').map(parseGeometryRef);
    const inventory = this.geometryRefs();
    check(requested.every(ref => inventory.some(value => sameGeometryRef(value, ref))),
      'Visible geometry reference is unknown');
    check(requested.every((ref, index) => requested.findIndex(value => sameGeometryRef(value, ref)) === index),
      'Visible geometry references must be unique');
    const hidden = inventory.filter(ref => !requested.some(value => sameGeometryRef(value, ref)));
    check(!this.clothFrame || requested.some(ref => ref.kind === 'surface'),
      'Clear cloth layer before hiding the native Surface');
    check(!this.fluidFrame || requested.some(ref => ref.kind === 'surface'),
      'Clear fluid layer before hiding the native Surface');
    check(this.surfaceMaterials.every(material => requested.some(ref => ref.kind === 'surface'
      && sameRef(ref, material.ref))), 'Clear Surface material before hiding its native Surface');
    const selection = this.selectedGeometry && !hidden.some(ref => sameGeometryRef(ref, this.selectedGeometry!))
      ? this.selectedGeometry : null;
    const selected = selection?.kind === 'surface'
      ? { modelId: selection.modelId, surfaceId: selection.surfaceId } : null;
    if (this.drawn === 'mesh' || this.drawn === 'qualified') this.present(this.packets, this.curves, this.camera, selected,
      this.motion, selection, this.geometryMotion, this.modelSet !== null || this.document !== null || this.assembly !== null || this.uniformCurve !== null
        || this.selectedUniformCurve !== null || this.nativeReplacement, hidden);
    this.hiddenGeometry = hidden;
    this.selected = selected;
    this.selectedGeometry = selection;
  }
  /** Update the viewport background color live without recreating the WebGPU device (#2883). */
  setBackground(background: readonly [number, number, number]): void {
    this.gpuLive();
    check(
      Array.isArray(background)
      && background.length === 3
      && background.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1),
      'Viewer background must be three finite RGB numbers in [0, 1]',
    );
    const next: Vec3 = [background[0], background[1], background[2]];
    this.options = { ...this.options, background: next };
    this.presenter.setBackground(next);
  }

  fit(): void {
    this.gpuLive();
    if (this.displayMeshes) { const bounds = this.displayMeshes.boundsScene;
      this.setView(cameraForBounds(bounds.min, bounds.max, this.canvas.width, this.canvas.height)); return; }
    if (this.qualifiedFaceScene) {
      const bounds = qualifiedFaceDisplayBounds(this.qualifiedFaceScene);
      this.setView(cameraForBounds(bounds.min, bounds.max, this.canvas.width, this.canvas.height)); return;
    }
    check(!this.mixedDepth, 'Combined Sphere/native fit is unavailable in mixed depth mode');
    if (this.shell) {
      const bounds = this.shell.boundsScene;
      check(bounds, 'Native Shell scene has no filled display geometry to fit');
      this.setView(cameraForBounds(bounds.min, bounds.max, this.canvas.width, this.canvas.height)); return;
    }
    const packets = this.packets.filter(entry => this.visible({ kind: 'surface',
      modelId: entry.modelId, surfaceId: entry.packet.surfaceId }));
    const curves = this.curves.filter(entry => this.visible({ kind: 'curve',
      modelId: entry.modelId, curveId: viewerCurveId(entry) }));
    check(packets.length + curves.length > 0, 'Viewer has no visible geometry');
    this.setView(fittedCamera(packets, curves, this.options.mmToSceneUnit, this.canvas.width, this.canvas.height,
      this.motion, this.geometryMotion));
  }
  fitQualifiedFace(input: ViewerQualifiedFaceFitInput): void {
    this.gpuLive();
    check(this.qualifiedFaceScene, 'Viewer has no current qualified Face scene');
    const bounds = qualifiedFaceAssetDisplayBounds(this.qualifiedFaceScene, input);
    this.setView(cameraForBounds(bounds.min, bounds.max, this.canvas.width, this.canvas.height));
  }
  fitGeometry(input: ViewerGeometryRef): void {
    this.gpuLive(); this.primitiveScope();
    const ref = parseGeometryRef(input);
    check(this.visible(ref), 'Geometry reference is hidden');
    const packets = ref.kind === 'surface' ? this.packets.filter(entry =>
      entry.modelId === ref.modelId && entry.packet.surfaceId === ref.surfaceId) : [];
    const curves = ref.kind === 'curve' ? this.curves.filter(entry =>
      entry.modelId === ref.modelId && viewerCurveId(entry) === ref.curveId) : [];
    check(packets.length + curves.length === 1, 'Unknown displayed geometry reference');
    this.setView(fittedCamera(packets, curves, this.options.mmToSceneUnit,
      this.canvas.width, this.canvas.height, this.motion, this.geometryMotion));
  }
  private nativeDocumentBodyBounds(ref: ViewerGeometryRef, documentRevision: number):
    { low: Vec3; high: Vec3 } {
    return computeNativeDocumentBodyBounds(
      this.document,
      this.documentBodies,
      ref,
      documentRevision,
      r => this.visible(r),
      this.motion,
      this.geometryMotion,
      this.options.mmToSceneUnit,
    );
  }
  fitNativeDocumentBody(input: ViewerNativeDocumentFitInput): void {
    this.gpuLive(); this.primitiveScope();
    const data = ownRecord(input, ['ref', 'documentRevision'], 'Native document fit');
    const ref = parseGeometryRef(data.ref);
    check(Number.isInteger(data.documentRevision) && (data.documentRevision as number) >= 0
      && (data.documentRevision as number) <= 2147483647,
    'Native document fit requires a bounded document revision');
    const { low, high } = this.nativeDocumentBodyBounds(ref, data.documentRevision as number);
    this.setView(cameraForBounds(low, high, this.canvas.width, this.canvas.height));
  }
  fitNativeDocumentBodies(input: ViewerNativeDocumentBodiesFitInput): void {
    this.gpuLive(); this.primitiveScope();
    const data = ownRecord(input, ['refs', 'documentRevision'], 'Native document body-set fit');
    check(Array.isArray(data.refs) && data.refs.length >= 2 && data.refs.length <= 4,
      'Native document body-set fit requires 2..4 references');
    const refs = denseArray(data.refs, data.refs.length, 'Native document body-set references')
      .map(parseGeometryRef);
    check(refs.every((ref, index) => refs.findIndex(other => sameGeometryRef(ref, other)) === index),
      'Native document body-set references must be unique');
    check(Number.isInteger(data.documentRevision) && (data.documentRevision as number) >= 0
      && (data.documentRevision as number) <= 2147483647,
    'Native document body-set fit requires a bounded document revision');
    const low: Vec3 = [Infinity, Infinity, Infinity], high: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const ref of refs) {
      const bounds = this.nativeDocumentBodyBounds(ref, data.documentRevision as number);
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], bounds.low[axis]);
        high[axis] = Math.max(high[axis], bounds.high[axis]);
      }
    }
    this.setView(cameraForBounds(low, high, this.canvas.width, this.canvas.height));
  }
  private visibleSceneBounds(): ViewerSceneBounds | null {
    if (this.displayMeshes) {
      const b = this.displayMeshes.boundsScene;
      return { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] };
    }
    if (this.qualifiedFaceScene) {
      const b = qualifiedFaceDisplayBounds(this.qualifiedFaceScene);
      return { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] };
    }
    if (this.shell?.boundsScene) {
      const b = this.shell.boundsScene;
      return { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] };
    }
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let found = false;
    for (const entry of this.packets) {
      const ref: ViewerGeometryRef = { kind: 'surface', modelId: entry.modelId, surfaceId: entry.packet.surfaceId };
      if (!this.visible(ref)) continue;
      const pose = surfacePose(ref, this.motion, this.geometryMotion);
      const pos = entry.packet.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const pt = displayVertex([pos[i], pos[i + 1], pos[i + 2]], pose, this.options.mmToSceneUnit);
        if (pt[0] < minX) minX = pt[0]; if (pt[1] < minY) minY = pt[1]; if (pt[2] < minZ) minZ = pt[2];
        if (pt[0] > maxX) maxX = pt[0]; if (pt[1] > maxY) maxY = pt[1]; if (pt[2] > maxZ) maxZ = pt[2];
        found = true;
      }
    }
    return found ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
  }
  private pickSurfaceForNavigation(xCss: number, yCss: number): { readonly pointScene: Vec3; readonly distanceScene: number } | null {
    if (this.disposed || this.drawn === 'none' || this.packets.length === 0) return null;
    try {
      const hit = pickViewerSurface(this.pickContext(), xCss, yCss);
      if (!hit) return null;
      return Number.isFinite(hit.distanceScene)
        ? { pointScene: [hit.positionScene[0], hit.positionScene[1], hit.positionScene[2]], distanceScene: hit.distanceScene }
        : null;
    } catch {
      return null;
    }
  }
  attachPointerControls(options: ViewerPointerControlOptions = {}): ViewerPointerControls {
    this.live();
    return attachViewerPointerControls(this.canvas, {
      getCamera: () => this.camera,
      setCamera: next => this.setView(extractMeshCamera(next)),
      orbit: (az, el) => this.orbit(az, el),
      pan: (dx, dy) => this.pan(dx, dy),
      zoom: factor => this.zoom(factor),
      pickSurface: (xCss, yCss) => this.pickSurfaceForNavigation(xCss, yCss),
      getVisibleBounds: () => this.visibleSceneBounds(),
    }, options);
  }
  attachSixDofControls(
    options: Omit<SixDofNavigationControllerOptions<MeshCamera>, 'host'> & {
      readonly isSketchMode?: () => boolean;
      readonly isWindowFocused?: () => boolean;
    } = {},
  ): SixDofNavigationController<MeshCamera> {
    this.live();
    const { isSketchMode, isWindowFocused, ...rest } = options;
    return createSixDofNavigationController<MeshCamera>({
      ...rest,
      host: {
        getCamera: () => this.camera,
        setCamera: next => this.setView(extractMeshCamera(next)),
        pickCenterSurface: () => {
          const rect = this.canvas.getBoundingClientRect();
          if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
            return null;
          }
          return this.pickSurfaceForNavigation(rect.width * 0.5, rect.height * 0.5);
        },
        getVisibleBounds: () => this.visibleSceneBounds(),
        ...(isSketchMode ? { isSketchMode } : {}),
        ...(isWindowFocused ? { isWindowFocused } : {}),
        getAspect: () => {
          const rect = this.canvas.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 1;
        },
      },
    });
  }
  attachKeyboardControls(options: ViewerKeyboardControlOptions = {}): ViewerKeyboardControls {
    this.live();
    return attachViewerKeyboardControls(this.canvas, {
      isDisposed: () => this.disposed,
      selectGeometry: ref => this.selectGeometry(ref),
      fit: () => this.fit(),
    }, options);
  }
  setView(input: MeshCamera): void {
    this.gpuLive(); const camera = validateMeshCamera(input);
    if (this.drawn === 'display') {
      check(this.displayMeshes, 'Display-mesh authority is missing');
      this.showDisplayMeshes(this.displayMeshes, camera);
    } else if (this.drawn === 'faces') {
      check(this.qualifiedFaceScene, 'Qualified Face authority is missing');
      const scene = prepareQualifiedFaceScene({ ...this.qualifiedFaceScene, camera });
      this.showFaces(scene);
      this.qualifiedFaceScene = scene;
    } else if (this.drawn === 'mixed') {
      check(this.mixedDepth, 'Mixed depth authority is missing');
      const frame = prepareMixedDepthFrame({ ...this.mixedDepth.frame, camera });
      this.showMixed(frame);
      this.mixedDepth = { native: this.mixedDepth.native, frame };
    } else if (this.drawn === 'shell') {
      check(this.shell, 'Shell authority is missing');
      this.showShell(this.shell.scene, camera);
    } else if (this.drawn !== 'none') this.present(this.packets, this.curves, camera, this.selected, this.motion);
    this.camera = camera;
  }
  orbit(deltaAzimuthRadians: number, deltaElevationRadians: number): void {
    this.gpuLive();
    this.setView(computeOrbitCamera(this.camera, deltaAzimuthRadians, deltaElevationRadians));
  }
  pan(deltaXScene: number, deltaYScene: number): void {
    this.gpuLive();
    this.setView(computePanCamera(this.camera, deltaXScene, deltaYScene));
  }
  zoom(factor: number): void {
    this.gpuLive();
    this.setView(computeZoomCamera(this.camera, factor));
  }
  private pickContext() {
    return {
      canvas: this.canvas,
      camera: this.camera,
      mmToSceneUnit: this.options.mmToSceneUnit,
      packets: this.packets,
      curves: this.curves,
      motion: this.motion,
      geometryMotion: this.geometryMotion,
      sectionClip: this.sectionClipScene(),
      visible: (ref: ViewerGeometryRef) => this.visible(ref),
      nativeModel: (modelId: string) => this.nativeModel(modelId),
    };
  }
  pick(xCss: number, yCss: number, options?: ViewerSurfacePickOptions): ViewerPick | null {
    this.gpuLive(); this.primitiveScope();
    return pickViewerSurface(this.pickContext(), xCss, yCss, options);
  }
  pickShell(point: ViewerGeometryPoint): ViewerShellPick | null {
    this.gpuLive();
    check(this.shell, 'Viewer has no current Shell scene');
    const rect = this.canvas.getBoundingClientRect();
    return pickViewerShell(this.shell, point, this.camera, this.options.mmToSceneUnit,
      this.canvas.width, this.canvas.height, rect.width, rect.height);
  }
  pickGeometry(pointInput: ViewerGeometryPoint,
    optionsInput?: ViewerGeometryPickOptions): ViewerGeometryPick | null {
    this.gpuLive(); this.primitiveScope();
    return pickViewerGeometry(this.pickContext(), pointInput, optionsInput);
  }
  select(input: ViewerRef | null): void {
    this.gpuLive();
    check(!this.qualifiedFaceScene, 'Qualified Face selection is unavailable');
    check(!this.mixedDepth, 'Mixed depth native selection is unavailable');
    if (this.shell) {
     
      check(input === null, 'Native Shell selection is unavailable'); return;
    }
    const selected = input === null ? null : parseRef(input);
    check(selected === null || this.packets.some(entry => this.visible({ kind: 'surface',
      modelId: entry.modelId, surfaceId: entry.packet.surfaceId }) && sameRef(
      { modelId: entry.modelId, surfaceId: entry.packet.surfaceId }, selected)), 'Unknown surface reference');
    check(!this.surfaceMaterials.some(material => sameRef(selected, material.ref)),
      'Clear Surface material before selecting the bound Surface');
    const geometrySelection: ViewerGeometryRef | null = selected
      ? { kind: 'surface', ...selected } : null;
    if (this.drawn === 'mesh' || this.drawn === 'qualified') this.present(this.packets, this.curves, this.camera, selected, this.motion,
      geometrySelection);
    this.selected = selected;
    this.selectedGeometry = geometrySelection;
  }
  selectGeometry(input: ViewerGeometryRef | null): void {
    this.gpuLive();
    check(!this.qualifiedFaceScene, 'Qualified Face selection is unavailable');
    check(!this.mixedDepth, 'Mixed depth native selection is unavailable');
    if (this.shell) {
     
      check(input === null, 'Native Shell selection is unavailable'); return;
    }
    const selection = input === null ? null : parseGeometryRef(input);
    check(selection === null || this.visible(selection), 'Geometry reference is hidden');
    if (selection?.kind === 'surface') {
      check(this.packets.some(entry => entry.modelId === selection.modelId
        && entry.packet.surfaceId === selection.surfaceId), 'Unknown displayed Surface reference');
      check(!this.surfaceMaterials.some(material => sameRef(selection, material.ref)),
        'Clear Surface material before selecting the bound Surface');
    } else if (selection?.kind === 'curve') {
      check(this.curves.some(entry => entry.modelId === selection.modelId
        && viewerCurveId(entry) === selection.curveId), 'Unknown displayed Curve reference');
    }
    const surface = selection?.kind === 'surface'
      ? { modelId: selection.modelId, surfaceId: selection.surfaceId } : null;
    if (this.drawn === 'mesh' || this.drawn === 'qualified') this.present(this.packets, this.curves, this.camera, surface, this.motion, selection);
    this.selected = surface;
    this.selectedGeometry = selection;
  }
  resize(width: number, height: number): void {
    this.gpuLive(); this.dimensions(width, height);
    this.presenter.setSize(width, height);
  }
  /** The lighting supported by this Viewer presentation path, as detached plain data. */
  getLightingCapabilities(): ViewerLightingCapabilities {
    this.gpuLive();
    const supported = (this.drawn === 'mesh' || this.drawn === 'qualified')
      && this.packets.length > 0 && !this.shell && !this.mixedDepth && !this.qualifiedFaceScene;
    const reason = supported ? null : this.shell
      ? 'Lighting controls are unavailable in this Viewer native Shell path'
      : this.mixedDepth ? 'Lighting controls are unavailable in this Viewer mixed depth path'
      : this.qualifiedFaceScene ? 'Lighting controls are unavailable in this Viewer independent qualified Face path'
      : 'Lighting controls require a loaded Surface in this Viewer primitive scene path';
    return structuredClone({ supported, reason,
      lighting: this.effectiveLighting() ?? DEFAULT_LIGHTING,
      defaultLighting: this.options.lighting ?? DEFAULT_LIGHTING,
      unsupported: {
        environmentMap: 'Environment maps are unavailable in this Viewer lighting control path',
        shadows: 'Shadows are unavailable in this Viewer lighting control path',
        postProcessing: 'Post processing is unavailable in this Viewer lighting control path',
      } });
  }
  /** Change ambient and directional light without rebuilding geometry or changing the camera. */
  setLighting(input: MeshLighting | null): void {
    this.gpuLive();
    const lighting = input === null ? null : parseLighting(input);
    const capabilities = this.getLightingCapabilities();
    check(capabilities.supported, capabilities.reason!);
    this.presenter.setLighting(this.effectiveLighting(lighting));
    this.acceptedLighting = lighting;
  }
  /** Read a detached copy of the active display section plane, or `null` when off (#2914). */
  getSectionPlane(): ViewerSectionPlaneV0 | null {
    this.gpuLive();
    return cloneSectionPlane(this.sectionPlane);
  }
  /**
   * Enable, update, or clear the display-only section plane (`SECTIONING.md`, #2914).
   * Normalizes `normal` and divides `offsetMM` by `|normal|`; kept half-space is
   * `dot(normal, pointMM) >= offsetMM`. Does not mutate CAD geometry or measurements.
   */
  setSectionPlane(input: ViewerSectionPlaneInputV0 | null): void {
    this.gpuLive();
    const supported = (this.drawn === 'mesh' || this.drawn === 'qualified' || this.drawn === 'display')
      && !this.shell && !this.mixedDepth && !this.qualifiedFaceScene;
    check(supported, 'Section plane requires a loaded primitive or display mesh scene');
    const next = input === null ? null : parseSectionPlane(input, this.options.mmToSceneUnit);
    const clip = this.sectionClipScene(next);
    if (typeof this.presenter.setClipPlane === 'function') {
      this.presenter.setClipPlane(clip);
    }
    this.sectionPlane = next;
  }
  /** Read the current GPU surface analysis state (Zebra, Draft Angle, Curvature, or none). */
  getSurfaceAnalysis(): Required<SurfaceAnalysisOptions> {
    this.gpuLive();
    return this.presenter.getSurfaceAnalysis();
  }
  /** Toggle or configure zero-overhead GPU surface analysis without rebuilding geometry or camera state. */
  setSurfaceAnalysis(options: SurfaceAnalysisOptions | null): void {
    this.gpuLive();
    this.presenter.setSurfaceAnalysis(options);
  }
  private reviewScene(): ViewerReviewSceneV1 {
    this.gpuLive(); this.primitiveScope();
    check(this.drawn === 'mesh' || this.drawn === 'qualified', 'Review requires a loaded primitive CAD scene');
    check(this.document !== null || this.assembly !== null,
      'Review requires a revisioned CAD document or assembly');
    const scene = this.assembly?.assembly ?? this.document!.document;
    // These small pins bind to the actual loaded subset, not to a caller-supplied label.
    // JSON tuples avoid delimiter collisions. No geometry/source text enters the saved state.
    const members = this.assembly
      ? this.assemblyInstances.map(value => JSON.stringify([value.instanceId, value.reference]))
      : this.documentBodies.map(value => JSON.stringify(value.binding));
    return { kind: this.assembly ? 'assembly' : 'document',
      id: 'assemblyId' in scene ? scene.assemblyId : scene.documentId,
      revision: scene.revision, mmToSceneUnit: this.options.mmToSceneUnit, members };
  }
  /** A detached, JSON-safe review of the current revision and loaded subset; excludes geometry. */
  captureReviewState(): ViewerReviewStateV1 {
    return structuredClone({ schema: 'barocss-viewer-review', version: 1, scene: this.reviewScene(),
      camera: this.camera, visibleGeometry: this.geometryRefs().filter(ref => this.visible(ref)),
      selectedGeometry: this.selectedGeometry });
  }
  /** Validate the complete candidate before drawing or changing accepted CPU state. */
  applyReviewState(input: unknown): void {
    this.presentReviewCandidate(this.prepareReviewCandidate(input));
  }
  private reviewContext() {
    return {
      scene: this.reviewScene(),
      inventory: this.geometryRefs(),
      hasClothFrame: this.clothFrame !== null,
      hasFluidFrame: this.fluidFrame !== null,
      surfaceMaterials: this.surfaceMaterials,
      acceptedLighting: this.acceptedLighting,
      getLightingCapabilities: () => this.getLightingCapabilities(),
      nativeModel: (modelId: string) => this.nativeModel(modelId),
    };
  }
  private prepareReviewCandidate(input: unknown): PreparedReviewCandidate {
    return prepareViewerReviewCandidate(input, this.reviewContext());
  }
  private presentReviewCandidate(candidate: PreparedReviewCandidate,
    lighting: MeshLighting | null = this.acceptedLighting): void {
    const { camera, hidden, surface, selection } = candidate;
    try {
      this.present(this.packets, this.curves, camera, surface, this.motion, selection, this.geometryMotion,
        this.drawn === 'qualified', hidden, this.particleLayer, this.surfaceMaterials, this.clothLayer, lighting);
    } catch (error) {
      // The shared presenter can fail after removing old meshes. Restore the accepted drawing.
      try { this.present(this.packets, this.curves, this.camera, this.selected, this.motion); }
      catch (recoveryError) { throw new AggregateError([error, recoveryError], 'Review display and recovery failed'); }
      throw error;
    }
    this.camera = camera; this.hiddenGeometry = hidden;
    this.selected = surface; this.selectedGeometry = selection;
    this.acceptedLighting = lighting;
  }
  /** Restore a review and its latest original-native distance as one accepted change. */
  applyMeasuredReviewState(input: unknown): ViewerNativePointDistance | null {
    const candidate = this.prepareMeasuredReviewCandidate(input);
    this.presentReviewCandidate(candidate.review, candidate.lighting);
    this.nativeMeasurement = candidate.result;
    return candidate.detached;
  }
  /** Check the complete candidate without presenting, adopting it, or changing measurement caches. */
  validateMeasuredReviewState(input: unknown): void {
    this.prepareMeasuredReviewCandidate(input);
  }
  private prepareMeasuredReviewCandidate(input: unknown): {
    review: PreparedReviewCandidate; lighting: MeshLighting | null;
    result: ViewerNativePointDistance | null; detached: ViewerNativePointDistance | null;
  } {
    return prepareViewerMeasuredReviewCandidate(input, this.reviewContext());
  }
  getState(): ViewerState {
    const status = this.disposed ? 'disposed' : this.packets.length + this.curves.length || this.shell?.boundsScene || this.qualifiedFaceScene || this.displayMeshes ? 'ready' : 'empty';
    return structuredClone({ status, displayMeshes: this.displayMeshes, frame: 'right-handed-y-up', sourceUnit: 'mm',
      mmToSceneUnit: this.options.mmToSceneUnit, camera: this.camera,
      lighting: this.acceptedLighting ?? this.options.lighting ?? null,
      surfaces: this.packets.map(entry => ({ modelId: entry.modelId, surfaceId: entry.packet.surfaceId })),
      curves: this.curves.map(entry => ({ modelId: entry.modelId, curveId: viewerCurveId(entry) })),
      visibleGeometry: this.geometryRefs().filter(ref => this.visible(ref)),
      curveSampleVersion: this.curves.length ? this.curves[0].sampleVersion : null,
      uniformCurve: this.uniformCurve,
      selectedUniformCurve: this.selectedUniformCurve,
      mixedDepth: this.mixedDepth,
      qualifiedFaceScene: this.qualifiedFaceScene,
      packets: this.packets,
      selected: this.selected, selectedGeometry: this.selectedGeometry,
      native: this.native, modelSet: this.modelSet, document: this.document,
      documentBodies: this.documentBodies, assembly: this.assembly, shell: this.shell,
      assemblyInstances: this.assemblyInstances, measurement: this.measurement,
      curveMeasurement: this.curveMeasurement, surfaceCurveMeasurement: this.surfaceCurveMeasurement,
      nativeMeasurement: this.nativeMeasurement, motion: this.motion,
      geometryMotion: this.geometryMotion, fluidFrame: this.fluidFrame, clothFrame: this.clothFrame,
      surfaceMaterial: this.surfaceMaterials.length === 1 ? this.surfaceMaterials[0] : null,
      surfaceMaterials: this.surfaceMaterials });
  }
  /** The drawn pixels once the current frame is on screen: RGBA, rows from the top. */
  readPixels(): Promise<Uint8Array> {
    this.gpuLive(); check(this.drawn !== 'none', 'Viewer has no geometry');
    return this.presenter.readPixels();
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sceneRequest++;
    try {
      this.presenter.dispose();
    } finally {
      this.drawn = 'none';
      this.displayMeshes = null;
      this.packets = [];
      this.curves = [];
      this.native = null;
      this.uniformCurve = null;
      this.selectedUniformCurve = null;
      this.mixedDepth = null;
      this.qualifiedFaceScene = null;
      this.nativeReplacement = false;
      this.appearanceDocument = null;
      this.acceptedLighting = null;
      this.sectionPlane = null;
      this.modelSet = null;
      this.document = null;
      this.documentBodies = [];
      this.shell = null;
      this.assembly = null;
      this.assemblyInstances = [];
      this.hiddenGeometry = [];
      this.measurement = null;
      this.curveMeasurement = null;
      this.surfaceCurveMeasurement = null;
      this.nativeMeasurement = null;
      this.fluidFrame = null;
      this.particleLayer = null;
      this.clothFrame = null;
      this.clothLayer = null;
      this.surfaceMaterials = [];
      this.selected = null;
      this.selectedGeometry = null;
      this.motion = null;
      this.geometryMotion = null;
    }
  }
}

/** A Viewer on a canvas (drawing with WebGPU through the @barocss/gpu viewer, or optional WebGL2/2D fallback). */
export async function createViewer(canvas: HTMLCanvasElement, options: ViewerOptions): Promise<Viewer> {
  check(typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement, 'Viewer requires an HTMLCanvasElement');
  const parsed = parseViewerOptions(options);
  const presenter = await Presenter.create(
    canvas,
    parsed.background,
    parsed.onDeviceEvent,
    parsed.fallback ?? 'none',
    parsed.onBackendSelected,
  );
  try { return new Viewer(canvas, parsed, presenter); }
  catch (error) {
    try { presenter.dispose(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Viewer creation and cleanup failed'); }
    throw error;
  }
}

/**
 * Create a Viewer with automatic universal fallback (`WebGPU -> WebGL2 -> 2D Canvas`)
 * when WebGPU is unavailable (Safari < 18, iOS WebViews, VDI, headless environments).
 */
export async function createUniversalViewer(canvas: HTMLCanvasElement, options: ViewerOptions): Promise<Viewer> {
  return createViewer(canvas, { fallback: 'auto', ...options });
}

export {
  createFallbackCore,
  renderDisplayMeshesSvg,
} from './fallback-presenter.js';
export type {
  DisplayMeshSvgOptions,
  FallbackCoreResult,
  ViewerFallbackMode,
  ViewerRenderBackend,
} from './fallback-presenter.js';

export { prepareViewerNativeSceneAppearance } from './native-scene-appearance.js';
export type { ViewerNativeSceneAppearanceInputV1, ViewerNativeSceneAppearanceContext,
  PreparedViewerNativeSceneAppearance } from './native-scene-appearance.js';

export type { ViewerWebGPUOptions, ViewerWebGPUStatus, UpdateResult as ViewerUpdateResult } from './native-backend.js';

// Native-document authored lights (async: they draw with WebGPU like the Viewer).
export { createNativeDirectionalLightWebGPUViewer } from './native-directional-light-webgpu.js';
export { ViewerNativeDirectionalLightError } from './native-directional-light-candidate.js';
export type { ViewerNativeDirectionalLightCode, ViewerNativeDirectionalLightOwner,
  ViewerNativeDirectionalLightInput, ViewerNativeDirectionalLightAccepted,
  ViewerNativeDirectionalLightPick } from './native-directional-light-candidate.js';
export type { ViewerNativeDirectionalLightWebGPU } from './native-directional-light-webgpu.js';

// Native-document surfaces with UV01 materials.
export { createNativeSurfaceUV01WebGPUViewer } from './native-surface-uv01-webgpu.js';
export { ViewerNativeSurfaceUV01Error } from './native-surface-uv01-candidate.js';
export type { ViewerNativeSurfaceUV01Code, ViewerNativeSurfaceUV01Owner, ViewerNativeSurfaceUV01Material,
  ViewerNativeSurfaceUV01Input, ViewerNativeSurfaceUV01Accepted, ViewerNativeSurfaceUV01Pick } from './native-surface-uv01-candidate.js';
export type { ViewerNativeSurfaceUV01WebGPU } from './native-surface-uv01-webgpu.js';

/** Native-document authored point lights. */
export { createNativePointLightWebGPUViewer } from './native-point-light-webgpu.js';
export { ViewerNativePointLightError } from './native-point-light-candidate.js';
export type { ViewerNativePointLightCode, ViewerNativePointLightOwner,
  ViewerNativePointLightInput, ViewerNativePointLightAccepted,
  ViewerNativePointLightPick } from './native-point-light-candidate.js';
export type { ViewerNativePointLightWebGPU } from './native-point-light-webgpu.js';

/** Bounded Curve126/Surface128 IGES exchange consumer for Viewer documents. */
export {
  VIEWER_IGES_UNSUPPORTED,
  prepareViewerIgesDocument,
  exportViewerDocumentIges,
} from './iges-exchange.js';
export type {
  ViewerIgesUnsupportedFeature,
  ViewerIgesPrepareOptions,
  ViewerIgesEntityMapping,
  ViewerIgesOrigin,
  ViewerIgesExchangeReport,
  ViewerIgesDocumentResult,
  ViewerIgesDocumentExportResult,
} from './iges-exchange.js';

/** Shared collaborative 3D review overlay plugin: spatial pins, measurement overlays, and revision ghost diff (#1701). */
export {
  DEFAULT_GHOST_DIFF_STATE,
  computeRevisionDiffSummary,
  createReviewOverlayController,
  formatReviewDistance,
  projectWorldPointToScreen,
} from './review-plugin.js';
export type {
  ProjectedMeasurementOverlay,
  ProjectedScreenPoint,
  ProjectedSpatialPin,
  ReviewDistanceUnit,
  ReviewGhostDiffMode,
  ReviewGhostDiffState,
  ReviewMeasurementInput,
  ReviewMeasurementOverlay,
  ReviewOverlayBundleV1,
  ReviewOverlayController,
  ReviewOverlayProjectionCamera,
  ReviewOverlaySnapshot,
  ReviewPinSeverity,
  ReviewProjectionOptions,
  ReviewSpatialPin,
  ReviewSpatialPinInput,
  RevisionDiffSummary,
  RevisionPartChangeKind,
  RevisionPartDiff,
  RevisionPartMetrics,
} from './review-plugin.js';

/** 6-DoF 3D mouse navigation (WebHID multi-device + OpenAxis bridge), traced surface pivot & stopZoomAtModel (#3876). */
export {
  HID_USAGE_MULTI_AXIS_CONTROLLER,
  HID_USAGE_PAGE_GENERIC_DESKTOP,
  OPEN_AXIS_DEFAULT_URL,
  SIX_DOF_AXIS_NAMES,
  SIX_DOF_HID_VENDOR_IDS,
  SIX_DOF_RAW_AXIS_CLAMP,
  WEB_HID_DEFAULT_FULL_SCALE,
  computeDragZoomFactor,
  computePivotOrbitCamera,
  computeSixDofCameraStep,
  computeSurfaceStoppedZoomCamera,
  createDefaultSixDofConfig,
  createOpenAxisBridgeAdapter,
  createSixDofNavigationController,
  createWebHidSixDofAdapter,
  extractMeshCamera,
  isEligibleSixDofHidDevice,
  mapSixDofMotion,
  mergeSixDofConfig,
  parseOpenAxisMessage,
  parseSixDofHidReport,
  recenterOrthographicCameraDepth,
  resetSixDofAxes,
  resolveTracedPivot,
  restoreDefaultSixDofConfig,
  validateOpenAxisUrl,
};
export type {
  OpenAxisBridgeAdapter,
  OpenAxisBridgeOptions,
  ParsedHidReportResult,
  PivotOrbitOptions,
  SixDofAxisBinding,
  SixDofAxisMap,
  SixDofAxisName,
  SixDofCameraStepContext,
  SixDofCameraStepResult,
  SixDofConnectedDeviceInfo,
  SixDofInputFrame,
  SixDofMotionVector,
  SixDofNavigationConfig,
  SixDofNavigationConfigPatch,
  SixDofNavigationController,
  SixDofNavigationControllerOptions,
  SixDofNavigationHost,
  SurfaceStoppedZoomOptions,
  SurfaceStoppedZoomResult,
  TracedPivotResolution,
  ViewerPivotIndicatorState,
  ViewerPivotSource,
  ViewerSceneBounds,
  WebHidCollectionLike,
  WebHidConnectionEventLike,
  WebHidDeviceLike,
  WebHidInputReportEventLike,
  WebHidNavigatorLike,
  WebHidSixDofAdapter,
  WebHidSixDofAdapterOptions,
  WebSocketLike,
};
