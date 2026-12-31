export type ViewerLayer = 'core' | 'materials' | 'photoreal' | 'extras' | 'orchestrator';

const ORCHESTRATOR_FILES = new Set<string>([
  'index.ts',
  'layers.ts',
  'viewer.ts',
  'viewer-types.ts',
  'viewer-helpers.ts',
  'viewer-error.ts',
  'shaders.ts',
]);

const MATERIALS_FILES = new Set<string>([
  'shaders/material-layer.ts',
]);

const PHOTOREAL_RE = /^(?:atrous-denoiser|path-trace[^/]*|studio-env|product-ground|transmissive-layers|viewer-post|viewer-env)\.ts$|^shaders\/(?:path-trace|product-studio|bloom|depth-of-field|gtao|env)\.ts$/;

const EXTRAS_RE = /^(?:webxr-spatial|digital-twin|bim-floating-origin|hiz-occlusion-culling|class-a-surface)\.ts$/;

/**
 * Classifies a file path relative to `packages/barocss-gpu/src/viewer/` into its
 * architectural layer (`core`, `materials`, `photoreal`, `extras`, or `orchestrator`).
 *
 * Layer direction invariants:
 * - `core` -> `materials` allowed; `core` -> `photoreal | extras` forbidden (ratcheted)
 * - `photoreal` -> `core | materials` allowed
 * - `extras` -> `core | materials` allowed; `extras` -> `photoreal` forbidden
 * - `materials` -> `core` only (single shader SSoT shared by `surface.ts` and `path-trace.ts`)
 */
export function classifyViewerModule(relativePath: string): ViewerLayer {
  const norm = relativePath.replace(/\\/g, '/');
  if (ORCHESTRATOR_FILES.has(norm) || /^(?:core|materials|photoreal|extras)\/index\.ts$/.test(norm)) {
    return 'orchestrator';
  }
  if (MATERIALS_FILES.has(norm)) return 'materials';
  if (PHOTOREAL_RE.test(norm)) return 'photoreal';
  if (EXTRAS_RE.test(norm)) return 'extras';
  return 'core';
}

export const VIEWER_LAYER_BASELINE_CORE_TO_PHOTOREAL: readonly string[] = Object.freeze([
  'shaders/surface.ts -> shaders/product-studio.ts',
  'viewer-pipelines.ts -> transmissive-layers.ts',
]);
