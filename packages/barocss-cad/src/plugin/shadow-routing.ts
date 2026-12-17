/**
 * Live Production Kernel Operation Shadow Routing (`#3596`).
 *
 * Routes real `fillet`, `boolean`, and `carve` evaluations through `KernelOpShadowHarness`
 * (defaulting to `GlobalKernelOpShadowHarness` in `'shadow-compare'` mode, guaranteeing safe
 * baseline return values unless an explicit corpus-certified `'override'` candidate is active).
 */
import { finishBrepEdges, type EdgeFinishKind } from '../blend/edge-finish.js';
import { booleanAnalytic, type AnalyticBooleanOperation } from '../brep/analytic-boolean.js';
import type { Brep } from '../brep/brep-core.js';
import {
  carveSolidFromViews,
  type CarveViewsOptions,
  type CarveViewsResult,
  type SilhouetteViewInput,
} from '../features/silhouette-carve.js';
import {
  GlobalKernelOpShadowHarness,
  type KernelOpExecutionMode,
  type KernelOpShadowHarness,
  type KernelOpSpec,
  type RescueValidationPolicy,
  type ShadowRunOutcome,
} from './shadow-harness.js';

export interface ShadowFilletInput {
  readonly brep: Brep;
  readonly op: EdgeFinishKind;
  readonly edges: readonly string[];
  readonly radius: number;
  readonly id?: string;
}

export interface ShadowBooleanInput {
  readonly a: Brep;
  readonly b: Brep;
  readonly op: AnalyticBooleanOperation;
}

export interface ShadowCarveInput {
  readonly views: readonly SilhouetteViewInput[];
  readonly options?: CarveViewsOptions;
}

export interface ShadowRouteCallOptions<TInput, TResult> {
  readonly harness?: KernelOpShadowHarness;
  readonly mode?: KernelOpExecutionMode;
  readonly candidate?: KernelOpSpec<TInput, TResult>;
  readonly maxVolumeDriftRatio?: number;
  readonly maxAbsVolumeDeltaMm3?: number;
  readonly requireTopologyMatch?: boolean;
  readonly maxHausdorffMm?: number;
  readonly minTopoKeyStabilityRatio?: number;
  readonly minSpeedupRatio?: number;
  readonly rescueValidation?: RescueValidationPolicy<TInput, TResult>;
}

/** Route a real B-Rep edge fillet/chamfer (`finishBrepEdges`) through the Shadow A/B Harness. */
export function runShadowFillet(
  input: ShadowFilletInput,
  options: ShadowRouteCallOptions<ShadowFilletInput, Brep> = {},
): ShadowRunOutcome<Brep> {
  const harness = options.harness ?? GlobalKernelOpShadowHarness;
  return harness.route(
    'fillet',
    input,
    (inp) => finishBrepEdges(inp.brep, inp.edges, inp.radius, inp.op, inp.id ?? 'shadow_fillet'),
    options,
  );
}

/** Route a real analytic B-Rep Boolean (`booleanAnalytic`) through the Shadow A/B Harness. */
export function runShadowBoolean(
  input: ShadowBooleanInput,
  options: ShadowRouteCallOptions<ShadowBooleanInput, Brep> = {},
): ShadowRunOutcome<Brep> {
  const harness = options.harness ?? GlobalKernelOpShadowHarness;
  return harness.route(
    'boolean',
    input,
    (inp) => booleanAnalytic(inp.a, inp.b, inp.op),
    options,
  );
}

/** Route a real multi-view silhouette carve (`carveSolidFromViews`) through the Shadow A/B Harness. */
export function runShadowCarve(
  input: ShadowCarveInput,
  options: ShadowRouteCallOptions<ShadowCarveInput, CarveViewsResult> = {},
): ShadowRunOutcome<CarveViewsResult> {
  const harness = options.harness ?? GlobalKernelOpShadowHarness;
  return harness.route(
    'carve',
    input,
    (inp) => carveSolidFromViews(inp.views, inp.options),
    options,
  );
}
