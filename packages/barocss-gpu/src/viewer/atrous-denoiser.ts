export type Vec3 = readonly [number, number, number];

export interface DenoiserPixel {
  readonly color: Vec3;
  readonly normal: Vec3;
  readonly depth: number;
  readonly albedo?: Vec3;
}

export interface ATrousFilterOptions {
  /** Luminance edge-stopping scale (higher = smoother across lighting changes). */
  readonly phiColor?: number;
  /** Normal edge-stopping scale (lower = sharper across normal creases). */
  readonly phiNormal?: number;
  /** Depth edge-stopping scale (lower = sharper across depth discontinuities). */
  readonly phiDepth?: number;
}

/** Normalized 1D B3-spline À-Trous kernel weights. */
export const ATROUS_KERNEL_1D = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16] as const;

function luminance(c: Vec3): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Single pass of an edge-stopping À-Trous / SVGF wavelet filter guided by
 * color luminance, surface normal, and linear depth.
 */
export function applyATrousWaveletPass(
  pixels: readonly DenoiserPixel[],
  width: number,
  height: number,
  stepWidth: number,
  options: ATrousFilterOptions = {},
): DenoiserPixel[] {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('width and height must be positive integers');
  }
  if (!Number.isInteger(stepWidth) || stepWidth <= 0) {
    throw new Error('stepWidth must be a positive integer');
  }
  if (pixels.length !== width * height) {
    throw new Error(`pixels length (${pixels.length}) must equal width*height (${width * height})`);
  }

  const phiColor = options.phiColor ?? 0.35;
  const phiNormal = options.phiNormal ?? 0.15;
  const phiDepth = options.phiDepth ?? 0.05;
  if (phiColor <= 0 || phiNormal <= 0 || phiDepth <= 0) {
    throw new Error('edge-stopping phi parameters must be positive');
  }

  const out: DenoiserPixel[] = new Array(pixels.length);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const center = pixels[y * width + x];
      const centerLum = luminance(center.color);

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let weightSum = 0;

      for (let ky = -2; ky <= 2; ky++) {
        const sy = Math.max(0, Math.min(height - 1, y + ky * stepWidth));
        const wy = ATROUS_KERNEL_1D[ky + 2];
        for (let kx = -2; kx <= 2; kx++) {
          const sx = Math.max(0, Math.min(width - 1, x + kx * stepWidth));
          const wx = ATROUS_KERNEL_1D[kx + 2];
          const sample = pixels[sy * width + sx];

          const lumDiff = Math.abs(luminance(sample.color) - centerLum);
          const wColor = Math.exp(-lumDiff / phiColor);

          const ndot = Math.max(0, Math.min(1, dot3(center.normal, sample.normal)));
          const normalDist = 1 - ndot;
          const wNormal = Math.exp(-normalDist / phiNormal);

          const depthDiff = Math.abs(sample.depth - center.depth);
          const wDepth = Math.exp(-depthDiff / phiDepth);

          const w = wx * wy * wColor * wNormal * wDepth;
          sumR += sample.color[0] * w;
          sumG += sample.color[1] * w;
          sumB += sample.color[2] * w;
          weightSum += w;
        }
      }

      const invW = weightSum > 1e-12 ? 1 / weightSum : 0;
      out[y * width + x] = {
        color: invW > 0 ? [sumR * invW, sumG * invW, sumB * invW] : center.color,
        normal: center.normal,
        depth: center.depth,
        ...(center.albedo ? { albedo: center.albedo } : {}),
      };
    }
  }

  return out;
}

/**
 * Computes RGB Beer-Lambert optical transmittance through a dielectric medium
 * of thickness `distance` with per-channel absorption coefficients `sigma`.
 */
export function computeBeerLambertTransmittance(
  absorptionCoeff: Vec3,
  distance: number,
): Vec3 {
  if (!Number.isFinite(distance) || distance < 0) {
    throw new Error('distance must be a non-negative finite number');
  }
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(absorptionCoeff[i]) || absorptionCoeff[i] < 0) {
      throw new Error(`absorptionCoeff[${i}] must be a non-negative finite number`);
    }
  }
  return [
    Math.exp(-absorptionCoeff[0] * distance),
    Math.exp(-absorptionCoeff[1] * distance),
    Math.exp(-absorptionCoeff[2] * distance),
  ];
}

/**
 * Computes Schlick Fresnel reflectance for a dielectric interface, returning 1.0
 * on total internal reflection.
 */
export function computeDielectricFresnelSchlick(
  cosThetaI: number,
  iorFrom: number = 1.0,
  iorTo: number = 1.49,
): number {
  if (!Number.isFinite(cosThetaI) || iorFrom <= 0 || iorTo <= 0) {
    throw new Error('cosThetaI must be finite and IOR values must be positive');
  }
  const cosI = Math.max(0, Math.min(1, cosThetaI));
  const eta = iorFrom / iorTo;
  const sinT2 = eta * eta * (1 - cosI * cosI);
  if (sinT2 > 1) return 1;
  const r0 = ((iorFrom - iorTo) / (iorFrom + iorTo)) ** 2;
  const oneMinus = 1 - cosI;
  return r0 + (1 - r0) * oneMinus ** 5;
}

/**
 * Computes shadow-catcher floor alpha from direct vs unoccluded irradiance.
 */
export function computeShadowCatcherAlpha(
  directLitIrradiance: number,
  unoccludedIrradiance: number,
  baseOpacity: number = 0.65,
): number {
  if (
    !Number.isFinite(directLitIrradiance) ||
    !Number.isFinite(unoccludedIrradiance) ||
    !Number.isFinite(baseOpacity)
  ) {
    throw new Error('shadow-catcher inputs must be finite numbers');
  }
  if (unoccludedIrradiance <= 1e-9) return 0;
  const ratio = Math.max(0, Math.min(1, directLitIrradiance / unoccludedIrradiance));
  const opacity = Math.max(0, Math.min(1, baseOpacity));
  return (1 - ratio) * opacity;
}

export const ATROUS_DENOISER_WGSL = /* wgsl */ `
struct ATrousUniforms {
  width: u32,
  height: u32,
  stepWidth: i32,
  phiColor: f32,
  phiNormal: f32,
  phiDepth: f32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> params: ATrousUniforms;
@group(0) @binding(1) var colorTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_2d<f32>;
@group(0) @binding(4) var outColorTex: texture_storage_2d<rgba16float, write>;

fn luma(rgb: vec3<f32>) -> f32 {
  return dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
}

@compute @workgroup_size(8, 8, 1)
fn cs_atrous_denoise(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.width || gid.y >= params.height) {
    return;
  }
  let kernel = array<f32, 5>(0.0625, 0.25, 0.375, 0.25, 0.0625);
  let maxCoord = vec2<i32>(i32(params.width) - 1, i32(params.height) - 1);
  let center = vec2<i32>(gid.xy);
  let cCol = textureLoad(colorTex, center, 0).rgb;
  let cNorm = textureLoad(normalTex, center, 0).xyz;
  let cDepth = textureLoad(depthTex, center, 0).r;
  let cLum = luma(cCol);

  var sumCol = vec3<f32>(0.0);
  var sumW = 0.0;

  for (var ky: i32 = -2; ky <= 2; ky = ky + 1) {
    let wy = kernel[ky + 2];
    for (var kx: i32 = -2; kx <= 2; kx = kx + 1) {
      let wx = kernel[kx + 2];
      let sc = clamp(center + vec2<i32>(kx, ky) * params.stepWidth, vec2<i32>(0), maxCoord);
      let sCol = textureLoad(colorTex, sc, 0).rgb;
      let sNorm = textureLoad(normalTex, sc, 0).xyz;
      let sDepth = textureLoad(depthTex, sc, 0).r;
      let wc = exp(-abs(luma(sCol) - cLum) / params.phiColor);
      let wn = exp(-(1.0 - clamp(dot(cNorm, sNorm), 0.0, 1.0)) / params.phiNormal);
      let wd = exp(-abs(sDepth - cDepth) / params.phiDepth);
      let w = wx * wy * wc * wn * wd;
      sumCol += sCol * w;
      sumW += w;
    }
  }
  let finalCol = select(cCol, sumCol / sumW, sumW > 1e-6);
  textureStore(outColorTex, center, vec4<f32>(finalCol, 1.0));
}
`;
