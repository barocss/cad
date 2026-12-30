// #3485: Roll-Over / Overflow Fillet & Post-Boolean Intersection-Edge Fillet Robustness.
//
// Pillar 1: Post-boolean intersection-edge chain healing (colinear/C1-tangent split-edge merging,
//           micro-sliver bridging/filtering, tangent seam dropping, and seam classification).
// Pillar 2: Automatic overflow / roll-over analysis and multi-strategy execution (direct,
//           smooth face-consumption overflow, cliff roll-over, narrow-face defeature-and-refillet,
//           and deterministic multi-wave boolean-intersection execution) with strict manifold proof.

export {
  type FilletSeamKind,
  type FilletOverflowStrategy,
  type PostBooleanChainHealOptions,
  type PostBooleanFilletChain,
  type PostBooleanChainHealReport,
  type FilletOverflowEdgeAnalysis,
  type FilletOverflowAnalysisReport,
  type ResilientFilletOptions,
  RESILIENT_FILLET_BUDGET_MS,
  RESILIENT_FILLET_STRATEGY_BUDGET_MS,
  type ResilientFilletResult,
} from './rollover-fillet/types.js';
export {
  healPostBooleanFilletChains,
} from './rollover-fillet/chain-heal.js';
export {
  computeCircularArcSpanRad,
} from './rollover-fillet/curved-reach.js';
export {
  analyzeFilletOverflow,
} from './rollover-fillet/overflow-analysis.js';
export {
  hasValidClosedSolidShells,
} from './rollover-fillet/defeature-refillet.js';
export {
  filletEdgesResilient,
} from './rollover-fillet/resilient-exec.js';
export { computeShellSignedVolume, isClosedShell } from '../brep/solid-shell-classify.js';
