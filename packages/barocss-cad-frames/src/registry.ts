// Registration bridge connecting `@barocss/cad-frames` into `@barocss/cad`'s `evaluateCadPart` (#2821 Phase 2).
import {
  registerFrameEndpointBeadHooks,
  registerKernelPartOperation,
} from '@barocss/cad/internal/part-kernel';
import {
  endpointContext,
  frameOperation,
  isEndpointBead,
  planEndpointBeads,
} from './part-frame.js';

export const CAD_FRAMES_OPERATION_KINDS = [
  'frame-member',
  'frame',
  'gusset',
  'end-cap',
  'weld-bead',
  'frame-base-plate',
  'frame-lug',
  'frame-clamp',
  'frame-splice',
  'frame-corner-bracket',
] as const;

let registered = false;

/**
 * Register all structural frame & weldment feature evaluators (`frame-member`, `frame`, `gusset`,
 * `end-cap`, `weld-bead`, `frame-base-plate`, `frame-lug`, `frame-clamp`, `frame-splice`) with
 * `@barocss/cad`'s `evaluateCadPart`. Idempotent — safe to call multiple times.
 */
export function registerCadFramesOperations(): void {
  if (registered) return;
  registerKernelPartOperation(CAD_FRAMES_OPERATION_KINDS, (f, t) => frameOperation(f, t));
  registerFrameEndpointBeadHooks({
    isEndpointBead,
    endpointContext,
    planEndpointBeads,
  });
  registered = true;
}
