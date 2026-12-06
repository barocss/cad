// Analytic principal curvature (k1, k2) vertex-attribute heatmap WGSL & CPU packers (#1548).

export type CurvatureHeatmapMetric = 'gaussian' | 'mean' | 'min-radius' | 'max-principal' | 'min-principal';

export const CURVATURE_METRIC_ID: Readonly<Record<CurvatureHeatmapMetric, number>> = {
  gaussian: 0,
  mean: 1,
  'min-radius': 2,
  'max-principal': 3,
  'min-principal': 4,
};

/** Evaluates a scalar curvature quantity from principal curvatures (k1, k2) in 1/mm. */
export function evaluateCurvatureMetric(k1: number, k2: number, metric: CurvatureHeatmapMetric): number {
  switch (metric) {
    case 'gaussian': return k1 * k2;
    case 'mean': return 0.5 * (k1 + k2);
    case 'min-radius': {
      const kMax = Math.max(Math.abs(k1), Math.abs(k2));
      return kMax > 1e-6 ? 1 / kMax : 1e6;
    }
    case 'max-principal': return Math.max(k1, k2);
    case 'min-principal': return Math.min(k1, k2);
  }
}

/** Packs per-vertex principal curvatures `(k1, k2)` into an interleaved `Float32Array` GPU vertex attribute. */
export function packPrincipalCurvatureAttribute(
  k1: ArrayLike<number>,
  k2: ArrayLike<number>,
): Float32Array {
  const n = Math.min(k1.length, k2.length);
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    out[i * 2] = k1[i];
    out[i * 2 + 1] = k2[i];
  }
  return out;
}

/** Perceptually balanced blue-cyan-green-yellow-red false-color ramp matching `curvatureRamp()` in WGSL. */
export function curvatureRampRGB(t: number): readonly [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  const r = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * u - 3)));
  const g = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * u - 2)));
  const b = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * u - 1)));
  return [r, g, b];
}

/**
 * Analytic principal-curvature heatmap shader consuming per-vertex `(k1, k2)` attributes
 * from `@barocss/cad` (`evaluateSurfaceCurvature`) with `fwidth` contour isolines.
 */
export const curvatureHeatmapWGSL = /* wgsl */ `
struct CurvatureUniforms {
  viewProj: mat4x4f,
  model: mat4x4f,
  range: vec4f,      // x=minVal, y=maxVal, z=isolineStep, w=isolineStrength
  mode: vec4u,       // x=metric (0=gaussian,1=mean,2=min-radius,3=maxK,4=minK), y=clampMinRadius
}
@group(0) @binding(0) var<uniform> uCurv: CurvatureUniforms;

struct VIn {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) kappa: vec2f, // (k1, k2) principal curvatures from @barocss/cad
}
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) normal: vec3f,
  @location(1) kappa: vec2f,
}

@vertex fn vs(in: VIn) -> VOut {
  var out: VOut;
  let world = uCurv.model * vec4f(in.position, 1.0);
  out.clip = uCurv.viewProj * world;
  out.normal = normalize((uCurv.model * vec4f(in.normal, 0.0)).xyz);
  out.kappa = in.kappa;
  return out;
}

fn curvatureScalar(k: vec2f, metric: u32) -> f32 {
  if (metric == 0u) { return k.x * k.y; }
  if (metric == 1u) { return 0.5 * (k.x + k.y); }
  if (metric == 2u) { return 1.0 / max(max(abs(k.x), abs(k.y)), 1e-6); }
  if (metric == 3u) { return max(k.x, k.y); }
  return min(k.x, k.y);
}

fn curvatureRamp(t: f32) -> vec3f {
  let u = clamp(t, 0.0, 1.0);
  return clamp(vec3f(
    1.5 - abs(4.0 * u - 3.0),
    1.5 - abs(4.0 * u - 2.0),
    1.5 - abs(4.0 * u - 1.0)
  ), vec3f(0.0), vec3f(1.0));
}

@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let val = curvatureScalar(in.kappa, uCurv.mode.x);
  let span = max(uCurv.range.y - uCurv.range.x, 1e-6);
  let t = clamp((val - uCurv.range.x) / span, 0.0, 1.0);
  var col = curvatureRamp(t);
  // Subtle fwidth-antialiased curvature contour isolines for CAD surface inspection.
  if (uCurv.range.z > 0.0 && uCurv.range.w > 0.0) {
    let scaled = val / uCurv.range.z;
    let dist = abs(fract(scaled - 0.5) - 0.5) / max(fwidth(scaled), 1e-5);
    let line = 1.0 - smoothstep(0.5, 1.5, dist);
    col = mix(col, vec3f(0.06, 0.08, 0.12), line * uCurv.range.w);
  }
  let ndl = 0.65 + 0.35 * abs(dot(normalize(in.normal), normalize(vec3f(0.4, 0.7, 0.6))));
  return vec4f(col * ndl, 1.0);
}
`;
