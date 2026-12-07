// R7: gpu's object facade — an immutable scene, shown in a Viewer — imported as `@barocss/gpu/api`.
// See apps/cad-studio/handover/notes/api-facade-design.md.
export { scene, show, Scene, VIEWS, LINE_MATERIAL, type SceneData, type SceneMesh, type SceneCamera, type FacadeMesh, type ViewName } from './scene.js';
export { BarocssError, type RefusalWhere, type SceneCode } from './refusal.js';
export {
  ENGINEERING_MATERIALS,
  STUDIO_LIGHTING_PRESETS,
  sampleEngineeringColormap,
  buildScalarVertexColors,
  EngineeringStage,
  createEngineeringStage,
  type EngineeringMaterialId,
  type StudioLightingPresetId,
  type ScalarColormapId,
  type EngineeringPartEntry,
  type EngineeringSectionSpec,
  type EngineeringStageStats,
  type EngineeringTopologyPick,
} from './engineering-sdk.js';
