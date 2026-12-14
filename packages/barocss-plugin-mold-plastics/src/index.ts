export {
  classifyMoldFaces,
  extractPartingLine,
  buildMoldPartingAndShutOffs,
  buildMoldToolingSplit,
} from './mold-tooling-split.js';
export type {
  MoldFaceCategory,
  MoldFaceClassification,
  MoldPartingLineChain,
  MoldShutOffPatch,
  MoldPartingSurfaceResult,
  MoldSideCoreSolid,
  MoldToolingSplitOptions,
  MoldToolingSplitResult,
} from './mold-tooling-split.js';

export {
  plasticRibNetwork,
  plasticMountingBoss,
  plasticSnapFit,
  plasticSnapCatch,
  plasticLipGroove,
  HEAT_SET_INSERT_PRESETS,
  type PlasticPlacementPlane,
  type PlasticRibNetworkOptions,
  type PlasticRibNetworkResult,
  type HeatSetInsertSize,
  type HeatSetInsertSpec,
  type PlasticMountingBossOptions,
  type PlasticMountingBossResult,
  type PlasticCantileverSnapFitOptions,
  type PlasticAnnularSnapFitOptions,
  type PlasticSnapFitOptions,
  type PlasticSnapFitResult,
  type PlasticSnapCatchOptions,
  type PlasticLipGrooveOptions,
  type PlasticLipGrooveResult,
} from './plastic-enclosure-suite.js';

export {
  analyzeDraftTangentChain,
  draftWallsNeutralPlane,
  draftFromPartingLine,
  draftPreFilletedWalls,
  type DraftPlaneSpec,
  type DraftTangentChainOptions,
  type DraftTangentChainReport,
  type NeutralPlaneDraftOptions,
  type NeutralPlaneDraftResult,
  type PartingLineDraftMode,
  type PartingLineDraftOptions,
  type PartingLineDraftResult,
  type PreFilletedDraftBlendRecord,
  type PreFilletedWallDraftOptions,
  type PreFilletedWallDraftResult,
} from './general-draft-engine.js';

export {
  MOLD_PLASTICS_ACTION_IDS,
  MOLD_PLASTICS_PLUGIN_ID,
  MOLD_PLASTICS_PLUGIN_VERSION,
  MOLD_PLASTICS_VIEW_IDS,
  createMoldPlasticsPlugin,
  moldPlasticsPlugin,
} from './plugin.js';
