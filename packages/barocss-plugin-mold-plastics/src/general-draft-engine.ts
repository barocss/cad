// Single source of truth lives in `@barocss/cad` (core draft engine); re-exported here for `@barocss/plugin-mold-plastics` convenience.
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
} from '@barocss/cad';
