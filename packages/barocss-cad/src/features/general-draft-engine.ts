/**
 * General Draft Engine (#3491):
 *  1. Neutral-Plane Draft with G1 Tangent Propagation across mixed planar, cylindrical,
 *     and extruded spline wall chains (`analyzeDraftTangentChain`, `draftWallsNeutralPlane`).
 *  2. 3D Parting-Line & Step Draft supporting non-planar 3D parting curves/edges with
 *     split-face upper/lower ruled surfaces and optional step-draft ledges (`draftFromPartingLine`).
 *  3. Fillet-Aware Pre-Filleted Wall Draft implementing automatic un-fillet -> draft -> re-fillet
 *     with G1/G2 continuity preservation and strict B-rep validation (`draftPreFilletedWalls`).
 *
 * Thin barrel re-exporting public types and entry points from `./general-draft/*`.
 */
export type {
  DraftPlaneSpec,
  DraftTangentChainOptions,
  DraftTangentChainReport,
  NeutralPlaneDraftOptions,
  NeutralPlaneDraftResult,
  PartingLineDraftMode,
  PartingLineDraftOptions,
  PartingLineDraftResult,
  PreFilletedDraftBlendRecord,
  PreFilletedWallDraftOptions,
  PreFilletedWallDraftResult,
} from './general-draft/types.js';

export {
  analyzeDraftTangentChain,
  draftWallsNeutralPlane,
} from './general-draft/neutral-chain.js';

export { draftFromPartingLine } from './general-draft/parting-line.js';
export { draftPreFilletedWalls } from './general-draft/pre-filleted.js';
