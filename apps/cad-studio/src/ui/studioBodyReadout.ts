import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { bodyTopologyCounts } from './bodyTopologyLabel';

export interface RenderedInstanceBodies {
  id: string;
  bodies: readonly BodyResult[];
}

export interface EvaluatedInstanceTiming {
  evalMs?: number;
}

export interface StatusBarReadoutInput {
  ortho: boolean;
  busy: boolean;
  slow: boolean;
  modelUnavailable: boolean;
  rootBodiesCount: number;
  shownBodies: readonly BodyResult[];
  lastMs: number;
  hasInstances: boolean;
  viewportInstances: readonly RenderedInstanceBodies[];
  instanceEntries: ReadonlyMap<string, EvaluatedInstanceTiming>;
  placedBusy: boolean;
}

export interface BrowserBodyReadoutInput {
  rootBodyCount: number;
  instanceCount: number;
  renderedInstanceBodyCount?: number;
  fresh: boolean;
  busy: boolean;
  instancesBusy?: boolean;
}

export interface BrowserBodyReadout {
  mode: 'part' | 'assembly';
  count: number;
  fresh: boolean;
  busy: boolean;
  scopeLabel: 'Base part' | 'Assembly';
}

export function formatEvalMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 ms';
  if (ms < 0.5) return '<1 ms';
  return `${Math.round(ms)} ms`;
}

export function countRenderedInstanceBodies(instances: readonly RenderedInstanceBodies[]): number {
  let total = 0;
  for (const inst of instances) total += inst.bodies.length;
  return total;
}

export function sumRenderedInstanceEvalMs(
  viewportInstances: readonly RenderedInstanceBodies[],
  instanceEntries: ReadonlyMap<string, EvaluatedInstanceTiming>,
): number | null {
  let total = 0;
  let found = false;
  for (const inst of viewportInstances) {
    const ms = instanceEntries.get(inst.id)?.evalMs;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
      total += ms;
      found = true;
    }
  }
  if (found) return total;
  for (const entry of instanceEntries.values()) {
    const ms = entry.evalMs;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
      total += ms;
      found = true;
    }
  }
  return found ? total : null;
}

/**
 * Resolve the bottom-left status readout:
 * - Part-only and mixed (root bodies + assembly instances) documents keep the root body counts & timing.
 * - Assembly-only documents (no root bodies, with rendered assembly instances) report the rendered
 *   assembly instance body topology counts and accumulated placed-instance evaluation timing.
 */
export function resolveStatusBarReadout(input: StatusBarReadoutInput): string {
  const hasRootBodies = input.shownBodies.length > 0;
  const isAssemblyOnly = !hasRootBodies && input.hasInstances;
  const statusBusy = input.busy || (isAssemblyOnly && input.placedBusy);
  if (statusBusy) return input.busy && input.slow ? 'Working…' : 'Computing…';
  if (input.modelUnavailable) {
    return input.rootBodiesCount ? 'Previous result · model evaluation failed' : 'Model evaluation failed';
  }
  const renderedInstanceBodies = hasRootBodies ? [] : input.viewportInstances.flatMap(inst => inst.bodies);
  const useAssemblyBodies = !hasRootBodies && renderedInstanceBodies.length > 0;
  const displayedBodies = useAssemblyBodies ? renderedInstanceBodies : input.shownBodies;
  const assemblyMs = useAssemblyBodies
    ? sumRenderedInstanceEvalMs(input.viewportInstances, input.instanceEntries)
    : null;
  const displayedMs = assemblyMs !== null ? assemblyMs : input.lastMs;
  return `${input.ortho ? 'Orthographic' : 'Perspective'} · ${bodyTopologyCounts(displayedBodies)} · ${formatEvalMs(displayedMs)}`;
}

/**
 * Resolve the left-panel BODIES / Browser count readout:
 * - Part-only and mixed documents keep the root part body count and "Base part" scope.
 * - Assembly-only documents report the rendered assembly instance body count and "Assembly" scope.
 */
export function resolveBrowserBodyReadout(input: BrowserBodyReadoutInput): BrowserBodyReadout {
  const isAssemblyOnly = input.rootBodyCount === 0 && input.instanceCount > 0;
  const instancesBusy = Boolean(input.instancesBusy);
  const count = isAssemblyOnly ? (input.renderedInstanceBodyCount ?? 0) : input.rootBodyCount;
  const busy = input.busy || (isAssemblyOnly && instancesBusy);
  const fresh = input.fresh && (!isAssemblyOnly || !instancesBusy);
  return {
    mode: isAssemblyOnly ? 'assembly' : 'part',
    count,
    fresh,
    busy,
    scopeLabel: isAssemblyOnly ? 'Assembly' : 'Base part',
  };
}
