// Half-resolution Ground-Truth Ambient Occlusion (GTAO) + separable edge-aware bilateral blur (#1548).

export interface GtaoUniformParams {
  readonly fullWidth: number;
  readonly fullHeight: number;
  readonly radiusWorld: number;
  readonly strength: number;
  readonly depthSigma?: number;
  readonly sliceCount?: number;
  readonly stepsPerSlice?: number;
}

/** Computes half-resolution dispatch dimensions for GTAO compute passes. */
export function gtaoHalfResSize(fullWidth: number, fullHeight: number): { readonly width: number; readonly height: number } {
  return {
    width: Math.max(1, Math.ceil(fullWidth / 2)),
    height: Math.max(1, Math.ceil(fullHeight / 2)),
  };
}

/**
 * Half-resolution GTAO compute shader (Jimenez et al. horizon-angle integration with
 * interleaved gradient noise and cosine-weighted hemisphere visibility).
 */
export const gtaoHalfResWGSL = /* wgsl */ `
struct GtaoParams {
  invProj: mat4x4f,
  size: vec4u,      // xy=halfResSize, zw=fullResSize
  settings: vec4f,  // x=radiusWorld, y=strength, z=projScalePx, w=isOrtho
  counts: vec4u,    // x=sliceCount, y=stepsPerSlice
}
@group(0) @binding(0) var depthTex: texture_depth_2d;
@group(0) @binding(1) var aoOut: texture_storage_2d<r16float, write>;
@group(0) @binding(2) var<uniform> uGtao: GtaoParams;

const PI = 3.14159265359;
const HALF_PI = 1.57079632679;

fn loadDepth(p: vec2i) -> f32 {
  let maxP = vec2i(uGtao.size.zw) - vec2i(1);
  return textureLoad(depthTex, clamp(p, vec2i(0), maxP), 0);
}

fn viewPos(p: vec2i, d: f32) -> vec3f {
  let full = vec2f(uGtao.size.zw);
  let ndc = vec2f((f32(p.x) + 0.5) / full.x * 2.0 - 1.0, 1.0 - (f32(p.y) + 0.5) / full.y * 2.0);
  let v = uGtao.invProj * vec4f(ndc, d, 1.0);
  return v.xyz / v.w;
}

fn integrateArc(h1: f32, h2: f32, nAngle: f32) -> f32 {
  let cosN = cos(nAngle);
  let sinN = sin(nAngle);
  let a1 = -cos(2.0 * h1 - nAngle) + cosN + 2.0 * h1 * sinN;
  let a2 = -cos(2.0 * h2 - nAngle) + cosN + 2.0 * h2 * sinN;
  return 0.25 * (a1 + a2);
}

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= uGtao.size.xy)) { return; }
  let fp = vec2i(id.xy * 2u);
  let d = loadDepth(fp);
  if (d <= 0.0) {
    textureStore(aoOut, vec2i(id.xy), vec4f(1.0, 0.0, 0.0, 1.0));
    return;
  }
  let P = viewPos(fp, d);
  let V = normalize(-P);
  let r = viewPos(fp + vec2i(1, 0), loadDepth(fp + vec2i(1, 0))) - P;
  let l = P - viewPos(fp - vec2i(1, 0), loadDepth(fp - vec2i(1, 0)));
  let u = viewPos(fp + vec2i(0, 1), loadDepth(fp + vec2i(0, 1))) - P;
  let w = P - viewPos(fp - vec2i(0, 1), loadDepth(fp - vec2i(0, 1)));
  let dx = select(l, r, dot(r, r) < dot(l, l));
  let dy = select(w, u, dot(u, u) < dot(w, w));
  var N = normalize(cross(dx, dy));
  if (dot(N, V) < 0.0) { N = -N; }

  let radius = uGtao.settings.x;
  let pxRadius = min(select(uGtao.settings.z * radius / max(-P.z, 1e-5), uGtao.settings.z * radius, uGtao.settings.w > 0.5), 64.0);
  if (pxRadius < 1.0) {
    textureStore(aoOut, vec2i(id.xy), vec4f(1.0, 0.0, 0.0, 1.0));
    return;
  }

  let slices = max(1u, min(uGtao.counts.x, 8u));
  let steps = max(1u, min(uGtao.counts.y, 8u));
  let noise = fract(52.9829189 * fract(0.06711056 * f32(id.x) + 0.00583715 * f32(id.y)));
  var visibility = 0.0;

  for (var s = 0u; s < slices; s++) {
    let phi = (f32(s) + noise) * (PI / f32(slices));
    let dir2 = vec2f(cos(phi), sin(phi));
    let sliceDir = vec3f(dir2.x, -dir2.y, 0.0);
    let orthoDir = sliceDir - V * dot(sliceDir, V);
    let axis = normalize(cross(sliceDir, V));
    let projN = N - axis * dot(N, axis);
    let projNLen = max(length(projN), 1e-5);
    let cosGamma = clamp(dot(projN, V) / projNLen, -1.0, 1.0);
    let sgn = select(-1.0, 1.0, dot(projN, orthoDir) >= 0.0);
    let nAngle = sgn * acos(cosGamma);

    var h1 = -1.0;
    var h2 = -1.0;
    for (var st = 1u; st <= steps; st++) {
      let stepPx = (f32(st) / f32(steps)) * pxRadius;
      for (var side = 0; side < 2; side++) {
        let signF = select(-1.0, 1.0, side == 0);
        let q = fp + vec2i(round(dir2 * stepPx * signF));
        let dq = loadDepth(q);
        if (dq <= 0.0) { continue; }
        let diff = viewPos(q, dq) - P;
        let dist = length(diff);
        if (dist < 1e-5) { continue; }
        let falloff = clamp(1.0 - (dist / radius) * (dist / radius), 0.0, 1.0);
        let horizonCos = mix(-1.0, dot(diff / dist, V), falloff);
        if (side == 0) { h1 = max(h1, horizonCos); } else { h2 = max(h2, horizonCos); }
      }
    }
    let a1 = nAngle + max(-acos(clamp(h1, -1.0, 1.0)) - nAngle, -HALF_PI);
    let a2 = nAngle + min(acos(clamp(h2, -1.0, 1.0)) - nAngle, HALF_PI);
    visibility += projNLen * integrateArc(a1, a2, nAngle);
  }
  let ao = clamp(1.0 - uGtao.settings.y * (1.0 - visibility / f32(slices)), 0.0, 1.0);
  textureStore(aoOut, vec2i(id.xy), vec4f(ao, 0.0, 0.0, 1.0));
}
`;

/**
 * Separable edge-aware bilateral blur compute shader (horizontal or vertical pass)
 * preserving sharp CAD depth discontinuities without silhouette halos.
 */
export const gtaoBilateralBlurWGSL = /* wgsl */ `
struct BlurParams {
  size: vec4u,      // xy=halfResSize, zw=fullResSize
  axis: vec4i,      // xy=(1,0) or (0,1), z=radius (default 3)
  weights: vec4f,   // x=depthSigma, y=spatialSigma
}
@group(0) @binding(0) var aoIn: texture_2d<f32>;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var aoOut: texture_storage_2d<r16float, write>;
@group(0) @binding(3) var<uniform> uBlur: BlurParams;

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= uBlur.size.xy)) { return; }
  let maxHalf = vec2i(uBlur.size.xy) - vec2i(1);
  let maxFull = vec2i(uBlur.size.zw) - vec2i(1);
  let center = vec2i(id.xy);
  let centerAO = textureLoad(aoIn, center, 0).r;
  let centerD = textureLoad(depthTex, clamp(center * 2, vec2i(0), maxFull), 0);
  if (centerD <= 0.0) {
    textureStore(aoOut, center, vec4f(1.0, 0.0, 0.0, 1.0));
    return;
  }
  let rad = clamp(uBlur.axis.z, 1, 6);
  let depthSigma = max(uBlur.weights.x, 1e-5);
  let spatialSigma = max(uBlur.weights.y, 0.5);
  var sum = centerAO;
  var totalW = 1.0;
  for (var k = -rad; k <= rad; k++) {
    if (k == 0) { continue; }
    let q = clamp(center + uBlur.axis.xy * k, vec2i(0), maxHalf);
    let qD = textureLoad(depthTex, clamp(q * 2, vec2i(0), maxFull), 0);
    if (qD <= 0.0) { continue; }
    let qAO = textureLoad(aoIn, q, 0).r;
    let wSpatial = exp(-f32(k * k) / (2.0 * spatialSigma * spatialSigma));
    let wDepth = exp(-abs(qD - centerD) / depthSigma);
    let w = wSpatial * wDepth;
    sum += qAO * w;
    totalW += w;
  }
  textureStore(aoOut, center, vec4f(sum / max(totalW, 1e-6), 0.0, 0.0, 1.0));
}
`;
