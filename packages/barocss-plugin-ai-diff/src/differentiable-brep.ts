/**
 * #3505 — Differentiable B-Rep & Analytic Parametric Geometry Jacobians (∂Face/∂p, ∂Volume/∂p).
 *
 * Thin barrel re-exporting public types, dual-number helpers, forward-mode evaluator,
 * and gradient-guided parametric optimizer from `./differentiable-brep/*`.
 */
export type {
  DualScalar,
  DualVec3,
  DifferentiableExpr,
  DifferentiableParameterSpec,
  DifferentiableSketchConstraint,
  DifferentiableExtrudeProfile,
  DifferentiableExtrudeFeature,
  DifferentiableRevolveProfile,
  DifferentiableRevolveFeature,
  DifferentiableFilletFeature,
  DifferentiableShellFeature,
  DifferentiableHoleFeature,
  DifferentiableBrepFeature,
  DifferentiableClearanceProbe,
  DifferentiableCadModel,
  DifferentiableFaceSample,
  DifferentiableClearanceResult,
  DifferentiableFeatureContribution,
  DifferentiableBrepEvaluation,
  DifferentiableOptimizationObjective,
  DifferentiableOptimizationOptions,
  DifferentiableOptimizationStep,
  DifferentiableOptimizationResult,
} from './differentiable-brep/types.js';

export {
  createDualScalar,
  dualAdd,
  dualSub,
  dualMul,
  dualDiv,
  dualSqrt,
  dualSin,
  dualCos,
} from './differentiable-brep/dual-math.js';

export { evaluateWithGradients } from './differentiable-brep/evaluate.js';
export { optimizeParametricCadWithGradients } from './differentiable-brep/optimize.js';
