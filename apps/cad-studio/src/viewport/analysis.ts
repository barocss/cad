// Surface analysis looks for the viewport, as the viewer's shader materials (WGSL, drawn unlit):
// zebra stripes — a striped environment's reflection, where a stripe that bends sharply or breaks shows a
// joint that is not smooth — and a curvature map — how fast the normal turns across the surface (from the
// pixel's own derivatives), flat blue through green to red.
import type {
  ShaderMaterial,
  SurfaceAnalysisAxis,
  SurfaceAnalysisCurvatureMetric,
  SurfaceAnalysisOptions,
  SurfaceAnalysisPullAxis,
} from '@barocss/gpu/viewer';

export interface SurfaceAnalysisSettings {
  readonly zebraAxis: SurfaceAnalysisAxis;
  readonly zebraStripes: number;
  readonly draftPullAxis: SurfaceAnalysisPullAxis;
  readonly draftAngle: number;
  readonly curvatureScale: number;
  readonly curvatureMetric: SurfaceAnalysisCurvatureMetric;
}

export const DEFAULT_SURFACE_ANALYSIS_SETTINGS: SurfaceAnalysisSettings = {
  zebraAxis: 'horizontal',
  zebraStripes: 12,
  draftPullAxis: 'z',
  draftAngle: 2,
  curvatureScale: 1,
  curvatureMetric: 'mean',
};

const MODE_ZEBRA_DEFAULT: SurfaceAnalysisOptions = { mode: 'zebra' };
const MODE_DRAFT_DEFAULT: SurfaceAnalysisOptions = { mode: 'draft' };
const MODE_CURVATURE_DEFAULT: SurfaceAnalysisOptions = { mode: 'curvature' };

/**
 * Zebra reflection stripes, draft-angle inspection, curvature heatmap, or the printing overhang map (AM2).
 * Zebra, draft, and curvature run on `@barocss/gpu`'s zero-overhead built-in `Viewer.surfaceAnalysis` uniform path.
 */
export type Analysis =
  | 'zebra'
  | 'draft'
  | 'curvature'
  | { readonly kind: 'zebra'; readonly axis?: SurfaceAnalysisAxis; readonly stripeCount?: number; readonly contrast?: number }
  | { readonly kind: 'draft'; readonly pullAxis?: SurfaceAnalysisPullAxis; readonly draftAngle?: number }
  | { readonly kind: 'curvature'; readonly curvatureScale?: number; readonly curvatureMetric?: SurfaceAnalysisCurvatureMetric }
  | { readonly kind: 'overhang'; readonly sinLimit: number; readonly bedZ: number };

export function analysisKeyOf(mode: Analysis | null): string | null {
  if (!mode) return null;
  if (typeof mode === 'string') return mode;
  switch (mode.kind) {
    case 'zebra':
      return `zebra:${mode.axis ?? 'horizontal'}:${mode.stripeCount ?? 12}:${mode.contrast ?? 1}`;
    case 'draft':
      return `draft:${mode.pullAxis ?? 'z'}:${mode.draftAngle ?? 2}`;
    case 'curvature':
      return `curvature:${mode.curvatureScale ?? 1}:${mode.curvatureMetric ?? 'mean'}`;
    case 'overhang':
      return `overhang:${mode.sinLimit}:${mode.bedZ}`;
  }
}

export function surfaceAnalysisOptionsOf(mode: Analysis | null): SurfaceAnalysisOptions | null {
  if (!mode) return null;
  if (mode === 'zebra') return MODE_ZEBRA_DEFAULT;
  if (mode === 'draft') return MODE_DRAFT_DEFAULT;
  if (mode === 'curvature') return MODE_CURVATURE_DEFAULT;
  switch (mode.kind) {
    case 'zebra':
      return { mode: 'zebra', axis: mode.axis, stripeCount: mode.stripeCount, contrast: mode.contrast };
    case 'draft':
      return { mode: 'draft', pullAxis: mode.pullAxis, draftAngle: mode.draftAngle };
    case 'curvature':
      return { mode: 'curvature', curvatureScale: mode.curvatureScale, curvatureMetric: mode.curvatureMetric };
    case 'overhang':
      return null;
  }
}

const VIEW = 'select(-frame.forward.xyz, normalize(frame.eye.xyz - world), frame.eye.w > 0.5)';

/** Reflect a tilted stripe pattern so that both upright and horizontal bends can change stripe phase. */
export const zebra = (stripes = 12): ShaderMaterial => ({
  declarations: /* wgsl */ `
fn zebraColor(world: vec3f, n: vec3f) -> vec3f {
  let v = ${VIEW};
  let r = reflect(-v, n);
  let stripeAxis = normalize(vec3f(0.4, 0.65, 0.646));
  let t = acos(clamp(dot(r, stripeAxis), -1.0, 1.0)) / 3.14159265 * materialParams.slot[0].x;
  let w = max(fwidth(t), 1e-4);
  let s = smoothstep(0.5 - w, 0.5 + w, abs(fract(t) - 0.5) * 2.0);
  return mix(vec3f(0.04), vec3f(0.92), s);
}
`,
  expression: 'zebraColor(world, normal)',
  params: [stripes],
});

/** The normal's turn per mm (1 / radius) across the pixel, scaled so `full` (1/mm) is red. */
export const curvature = (full = 0.2): ShaderMaterial => ({
  declarations: /* wgsl */ `
fn curvatureColor(world: vec3f, n: vec3f) -> vec3f {
  let dn = length(dpdx(n)) + length(dpdy(n));
  let dp = max(length(dpdx(world)) + length(dpdy(world)), 1e-6);
  let k = clamp(dn / dp / materialParams.slot[0].x, 0.0, 1.0);
  let low = mix(vec3f(0.15, 0.3, 0.85), vec3f(0.2, 0.8, 0.35), clamp(k * 2.0, 0.0, 1.0));
  return mix(low, vec3f(0.9, 0.2, 0.15), clamp(k * 2.0 - 1.0, 0.0, 1.0));
}
`,
  expression: 'curvatureColor(world, normal)',
  params: [full],
});

/** AM2's overhang map along +Z: past the limit red, facing down on the bed grey, the rest pale. */
export const overhang = (sinLimit: number, bedZ: number): ShaderMaterial => ({
  declarations: /* wgsl */ `
fn overhangColor(world: vec3f, n: vec3f) -> vec3f {
  let down = -normalize(n).z;
  if (down > 0.999 && world.z < materialParams.slot[0].y + 1e-3) { return vec3f(0.45); }
  if (down > materialParams.slot[0].x) { return mix(vec3f(0.95, 0.55, 0.2), vec3f(0.85, 0.12, 0.1), clamp((down - materialParams.slot[0].x) * 4.0, 0.0, 1.0)); }
  return vec3f(0.82, 0.86, 0.8);
}
`,
  expression: 'overhangColor(world, normal)',
  params: [sinLimit, bedZ],
});

