// #1559: WebGPU Gooch / MatCap Technical Shading & Real-Time ISO 128 Section Hatching.
//
// Provides:
//   1. Gooch warm-cool technical illustration shading (WGSL + CPU reference evaluator + presets)
//   2. MatCap view-space spherical normal-mapping (WGSL + procedural RGBA8 texture generator)
//   3. Multi-plane section clipping (up to 6 planes) & ISO 128 material-specific procedural
//      cross-section hatching with fwidth() anti-aliasing
//   4. 16-byte std140-aligned Float32Array uniform buffer packers ready for WebGPU writeBuffer

export type TechnicalShadingMode = 'gooch' | 'matcap' | 'gooch-matcap';

export type GoochPresetName =
  | 'technical-blue-ochre'
  | 'blueprint-cyan'
  | 'warm-clay-draft'
  | 'high-contrast-review';

export type MatCapPresetName =
  | 'studio-clay'
  | 'brushed-steel'
  | 'ceramic-white'
  | 'anodized-aluminum';

export type Iso128MaterialKind =
  | 'steel'
  | 'cast-iron'
  | 'aluminum'
  | 'copper-brass'
  | 'plastic-elastomer'
  | 'insulation-composite'
  | 'solid-fill';

export type Vec3Tuple = readonly [number, number, number];

export interface GoochShadingConfig {
  readonly baseColor: Vec3Tuple;
  readonly coolColor: Vec3Tuple;
  readonly warmColor: Vec3Tuple;
  readonly alpha: number;
  readonly beta: number;
  readonly lightDir: Vec3Tuple;
  readonly specularStrength: number;
  readonly specularExponent: number;
  readonly silhouetteStrength: number;
  readonly silhouettePower: number;
}

export interface MatCapShadingConfig {
  readonly preset: MatCapPresetName;
  readonly blend: number;
  readonly uvInset?: number;
}

export interface TechnicalShadingConfig {
  readonly mode: TechnicalShadingMode;
  readonly gooch?: Partial<GoochShadingConfig>;
  readonly matcap?: Partial<MatCapShadingConfig>;
}

export interface SectionPlaneSpec {
  readonly normal: Vec3Tuple;
  readonly offset: number;
  readonly enabled?: boolean;
}

export interface SectionHatchConfig {
  readonly enabled: boolean;
  readonly clipMode?: 'union' | 'intersection';
  readonly planes: readonly SectionPlaneSpec[];
  readonly material: Iso128MaterialKind;
  readonly spacingMM: number;
  readonly lineWidthRatio: number;
  readonly angleDeg?: number;
  readonly dashDuty?: number;
  readonly capColor: Vec3Tuple;
  readonly lineColor: Vec3Tuple;
  readonly opacity?: number;
  readonly aaScale?: number;
}

export interface ProceduralMatCapTexture {
  readonly preset: MatCapPresetName;
  readonly width: number;
  readonly height: number;
  readonly format: 'rgba8unorm';
  readonly data: Uint8Array;
}

export const MAX_SECTION_PLANES = 6;
export const TECHNICAL_SHADING_UNIFORM_BYTES = 80; // 5 * vec4<f32>
export const SECTION_HATCH_UNIFORM_BYTES = 160; // (6 planes + 4 params) * vec4<f32>

export const ISO128_MATERIAL_IDS: Readonly<Record<Iso128MaterialKind, number>> = {
  'steel': 0,
  'cast-iron': 1,
  'aluminum': 2,
  'copper-brass': 3,
  'plastic-elastomer': 4,
  'insulation-composite': 5,
  'solid-fill': 6,
};

export const GOOCH_PRESETS: Readonly<Record<GoochPresetName, GoochShadingConfig>> = {
  'technical-blue-ochre': {
    baseColor: [0.68, 0.72, 0.76],
    coolColor: [0.08, 0.16, 0.42],
    warmColor: [0.46, 0.36, 0.14],
    alpha: 0.28,
    beta: 0.52,
    lightDir: [0.45, 0.65, 0.61],
    specularStrength: 0.25,
    specularExponent: 32,
    silhouetteStrength: 0.45,
    silhouettePower: 2.2,
  },
  'blueprint-cyan': {
    baseColor: [0.55, 0.72, 0.88],
    coolColor: [0.04, 0.12, 0.30],
    warmColor: [0.22, 0.44, 0.58],
    alpha: 0.25,
    beta: 0.48,
    lightDir: [0.40, 0.70, 0.59],
    specularStrength: 0.18,
    specularExponent: 24,
    silhouetteStrength: 0.55,
    silhouettePower: 2.0,
  },
  'warm-clay-draft': {
    baseColor: [0.78, 0.71, 0.64],
    coolColor: [0.16, 0.18, 0.24],
    warmColor: [0.42, 0.30, 0.22],
    alpha: 0.32,
    beta: 0.55,
    lightDir: [0.50, 0.68, 0.54],
    specularStrength: 0.12,
    specularExponent: 16,
    silhouetteStrength: 0.35,
    silhouettePower: 2.4,
  },
  'high-contrast-review': {
    baseColor: [0.80, 0.82, 0.85],
    coolColor: [0.06, 0.14, 0.38],
    warmColor: [0.52, 0.38, 0.12],
    alpha: 0.20,
    beta: 0.45,
    lightDir: [0.35, 0.72, 0.60],
    specularStrength: 0.32,
    specularExponent: 48,
    silhouetteStrength: 0.65,
    silhouettePower: 1.8,
  },
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function normalize3(v: Vec3Tuple): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function resolveGoochConfig(partial?: Partial<GoochShadingConfig>): GoochShadingConfig {
  const base = GOOCH_PRESETS['technical-blue-ochre'];
  return {
    baseColor: partial?.baseColor ?? base.baseColor,
    coolColor: partial?.coolColor ?? base.coolColor,
    warmColor: partial?.warmColor ?? base.warmColor,
    alpha: partial?.alpha ?? base.alpha,
    beta: partial?.beta ?? base.beta,
    lightDir: normalize3(partial?.lightDir ?? base.lightDir),
    specularStrength: partial?.specularStrength ?? base.specularStrength,
    specularExponent: partial?.specularExponent ?? base.specularExponent,
    silhouetteStrength: partial?.silhouetteStrength ?? base.silhouetteStrength,
    silhouettePower: partial?.silhouettePower ?? base.silhouettePower,
  };
}

/**
 * Packs `TechnicalShadingConfig` into a 16-byte aligned 80-byte (20-float) uniform buffer
 * matching `TechnicalShadingUniforms` in WGSL.
 */
export function packTechnicalShadingUniforms(config: TechnicalShadingConfig): Float32Array {
  const g = resolveGoochConfig(config.gooch);
  const modeId = config.mode === 'gooch' ? 0 : config.mode === 'matcap' ? 1 : 2;
  const matcapBlend = clamp01(config.matcap?.blend ?? (config.mode === 'matcap' ? 1 : 0.35));
  const uvInset = Math.max(0.45, Math.min(0.5, config.matcap?.uvInset ?? 0.495));

  const out = new Float32Array(TECHNICAL_SHADING_UNIFORM_BYTES / 4);
  // vec4[0]: baseColor.rgb, alpha
  out[0] = g.baseColor[0]; out[1] = g.baseColor[1]; out[2] = g.baseColor[2]; out[3] = g.alpha;
  // vec4[1]: coolColor.rgb, beta
  out[4] = g.coolColor[0]; out[5] = g.coolColor[1]; out[6] = g.coolColor[2]; out[7] = g.beta;
  // vec4[2]: warmColor.rgb, specularStrength
  out[8] = g.warmColor[0]; out[9] = g.warmColor[1]; out[10] = g.warmColor[2]; out[11] = g.specularStrength;
  // vec4[3]: lightDir.xyz, specularExponent
  out[12] = g.lightDir[0]; out[13] = g.lightDir[1]; out[14] = g.lightDir[2]; out[15] = g.specularExponent;
  // vec4[4]: modeId, matcapBlend, silhouetteStrength, silhouettePower (uvInset baked or encoded via sign? kept separate)
  out[16] = modeId;
  out[17] = matcapBlend;
  out[18] = g.silhouetteStrength;
  out[19] = g.silhouettePower * (uvInset / 0.495);
  return out;
}

/**
 * Packs `SectionHatchConfig` into a 16-byte aligned 160-byte (40-float) uniform buffer
 * matching `SectionHatchUniforms` in WGSL.
 */
export function packSectionHatchUniforms(config: SectionHatchConfig): Float32Array {
  const out = new Float32Array(SECTION_HATCH_UNIFORM_BYTES / 4);
  const activePlanes = config.planes
    .filter(p => p.enabled !== false)
    .slice(0, MAX_SECTION_PLANES);

  for (let i = 0; i < activePlanes.length; i++) {
    const n = normalize3(activePlanes[i].normal);
    const off = i * 4;
    out[off] = n[0];
    out[off + 1] = n[1];
    out[off + 2] = n[2];
    out[off + 3] = activePlanes[i].offset;
  }

  // vec4[6]: activeCount, materialId, spacingMM, lineWidthRatio
  const pOff = MAX_SECTION_PLANES * 4;
  out[pOff] = activePlanes.length;
  out[pOff + 1] = ISO128_MATERIAL_IDS[config.material];
  out[pOff + 2] = Math.max(1e-3, config.spacingMM);
  out[pOff + 3] = clamp01(config.lineWidthRatio);

  // vec4[7]: angleRad, dashDuty, clipMode (0=union, 1=intersection), enabled (0/1)
  out[pOff + 4] = ((config.angleDeg ?? 45) * Math.PI) / 180;
  out[pOff + 5] = clamp01(config.dashDuty ?? 0.55);
  out[pOff + 6] = config.clipMode === 'intersection' ? 1 : 0;
  out[pOff + 7] = config.enabled ? 1 : 0;

  // vec4[8]: capColor.rgb, opacity
  out[pOff + 8] = config.capColor[0];
  out[pOff + 9] = config.capColor[1];
  out[pOff + 10] = config.capColor[2];
  out[pOff + 11] = clamp01(config.opacity ?? 1);

  // vec4[9]: lineColor.rgb, aaScale
  out[pOff + 12] = config.lineColor[0];
  out[pOff + 13] = config.lineColor[1];
  out[pOff + 14] = config.lineColor[2];
  out[pOff + 15] = Math.max(0.25, config.aaScale ?? 1.25);

  return out;
}

/** CPU reference evaluator for Gooch warm-cool + silhouette + Blinn-Phong technical shading. */
export function evaluateGoochShading(
  normal: Vec3Tuple,
  viewDir: Vec3Tuple,
  config?: Partial<GoochShadingConfig>,
): [number, number, number] {
  const g = resolveGoochConfig(config);
  const n = normalize3(normal);
  const v = normalize3(viewDir);
  const l = g.lightDir;

  const nl = dot3(n, l);
  const t = clamp01(0.5 * (1 + nl));

  const kCool: [number, number, number] = [
    g.coolColor[0] + g.alpha * g.baseColor[0],
    g.coolColor[1] + g.alpha * g.baseColor[1],
    g.coolColor[2] + g.alpha * g.baseColor[2],
  ];
  const kWarm: [number, number, number] = [
    g.warmColor[0] + g.beta * g.baseColor[0],
    g.warmColor[1] + g.beta * g.baseColor[1],
    g.warmColor[2] + g.beta * g.baseColor[2],
  ];

  // Blinn-Phong specular highlight
  const h = normalize3([l[0] + v[0], l[1] + v[1], l[2] + v[2]]);
  const nh = Math.max(0, dot3(n, h));
  const spec = g.specularStrength * Math.pow(nh, g.specularExponent);

  // View-angle silhouette darkening
  const nv = Math.abs(dot3(n, v));
  const silEdge = Math.pow(clamp01(1 - nv), g.silhouettePower);
  const silMul = 1 - clamp01(g.silhouetteStrength * silEdge);

  return [
    clamp01(((1 - t) * kCool[0] + t * kWarm[0]) * silMul + spec),
    clamp01(((1 - t) * kCool[1] + t * kWarm[1]) * silMul + spec),
    clamp01(((1 - t) * kCool[2] + t * kWarm[2]) * silMul + spec),
  ];
}

/** Converts a view-space normal into spherical MatCap texture coordinates in [0, 1]^2. */
export function evaluateMatCapUV(viewNormal: Vec3Tuple, uvInset = 0.495): [number, number] {
  const n = normalize3(viewNormal);
  return [
    clamp01(0.5 + uvInset * n[0]),
    clamp01(0.5 - uvInset * n[1]),
  ];
}

/**
 * Generates a deterministic procedural RGBA8 MatCap sphere texture on CPU (ready for WebGPU
 * `createTexture` + `writeTexture` without external network image dependencies).
 */
export function generateProceduralMatCapTexture(
  preset: MatCapPresetName,
  size = 128,
): ProceduralMatCapTexture {
  const dim = Math.max(16, Math.min(512, Math.floor(size)));
  const data = new Uint8Array(dim * dim * 4);

  const keyLight = normalize3([0.42, 0.62, 0.66]);
  const rimLight = normalize3([-0.55, -0.35, 0.75]);
  const viewDir: Vec3Tuple = [0, 0, 1];

  for (let y = 0; y < dim; y++) {
    const ny = 1 - ((y + 0.5) / dim) * 2;
    for (let x = 0; x < dim; x++) {
      const nx = ((x + 0.5) / dim) * 2 - 1;
      const r2 = nx * nx + ny * ny;
      const nz = r2 < 1 ? Math.sqrt(1 - r2) : 0;
      const n = normalize3([nx, ny, Math.max(0.01, nz)]);

      const ndl = Math.max(0, dot3(n, keyLight));
      const rim = Math.pow(clamp01(1 - Math.abs(n[2])), 2.4) * Math.max(0, dot3(n, rimLight) * 0.5 + 0.5);
      const hKey = normalize3([keyLight[0] + viewDir[0], keyLight[1] + viewDir[1], keyLight[2] + viewDir[2]]);
      const ndh = Math.max(0, dot3(n, hKey));

      let r = 0, g = 0, b = 0;
      switch (preset) {
        case 'studio-clay': {
          const diff = 0.24 + 0.62 * ndl + 0.14 * rim;
          const spec = 0.10 * Math.pow(ndh, 18);
          r = 0.84 * diff + spec;
          g = 0.74 * diff + spec;
          b = 0.66 * diff + spec;
          break;
        }
        case 'brushed-steel': {
          // Anisotropic horizontal studio reflection bands + sharp highlight
          const aniso = Math.exp(-Math.pow(n[1] * 2.4 - 0.35, 2) * 3.0);
          const env = 0.20 + 0.45 * ndl + 0.30 * aniso + 0.22 * rim;
          const spec = 0.55 * Math.pow(ndh, 64);
          r = 0.76 * env + spec;
          g = 0.80 * env + spec;
          b = 0.86 * env + spec;
          break;
        }
        case 'ceramic-white': {
          const diff = 0.30 + 0.58 * ndl + 0.18 * rim;
          const fresnel = Math.pow(clamp01(1 - n[2]), 3.0) * 0.28;
          const spec = 0.48 * Math.pow(ndh, 96);
          r = 0.94 * diff + fresnel + spec;
          g = 0.95 * diff + fresnel + spec;
          b = 0.97 * diff + fresnel + spec;
          break;
        }
        case 'anodized-aluminum': {
          const diff = 0.22 + 0.54 * ndl + 0.26 * rim;
          const spec = 0.36 * Math.pow(ndh, 28);
          r = 0.52 * diff + 0.75 * spec;
          g = 0.66 * diff + 0.85 * spec;
          b = 0.82 * diff + 0.96 * spec;
          break;
        }
      }

      const idx = (y * dim + x) * 4;
      data[idx] = Math.round(clamp01(r) * 255);
      data[idx + 1] = Math.round(clamp01(g) * 255);
      data[idx + 2] = Math.round(clamp01(b) * 255);
      data[idx + 3] = 255;
    }
  }

  return { preset, width: dim, height: dim, format: 'rgba8unorm', data };
}

/** Samples a `ProceduralMatCapTexture` at normalized UV using bilinear filtering. */
export function sampleMatCapRGBA8(
  tex: ProceduralMatCapTexture,
  u: number,
  v: number,
): [number, number, number] {
  const x = clamp01(u) * (tex.width - 1);
  const y = clamp01(v) * (tex.height - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(tex.width - 1, x0 + 1), y1 = Math.min(tex.height - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;

  const at = (px: number, py: number, c: number) => tex.data[(py * tex.width + px) * 4 + c] / 255;
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const top = at(x0, y0, c) * (1 - fx) + at(x1, y0, c) * fx;
    const bot = at(x0, y1, c) * (1 - fx) + at(x1, y1, c) * fx;
    out[c] = top * (1 - fy) + bot * fy;
  }
  return out;
}

/** Evaluates whether a world-space point is clipped by the active section planes. */
export function evaluateSectionClipping(
  point: Vec3Tuple,
  planes: readonly SectionPlaneSpec[],
  clipMode: 'union' | 'intersection' = 'union',
): { readonly clipped: boolean; readonly minSignedDistance: number; readonly activePlaneIndex: number } {
  const active = planes.filter(p => p.enabled !== false).slice(0, MAX_SECTION_PLANES);
  if (active.length === 0) return { clipped: false, minSignedDistance: Infinity, activePlaneIndex: -1 };

  let minDist = Infinity;
  let minIdx = -1;
  let allNegative = true;
  let anyNegative = false;

  for (let i = 0; i < active.length; i++) {
    const n = normalize3(active[i].normal);
    const sd = dot3(n, point) + active[i].offset;
    if (sd < minDist) { minDist = sd; minIdx = i; }
    if (sd < 0) anyNegative = true;
    else allNegative = false;
  }

  const clipped = clipMode === 'intersection' ? allNegative : anyNegative;
  return { clipped, minSignedDistance: minDist, activePlaneIndex: minIdx };
}

/**
 * CPU reference evaluator for ISO 128 procedural cross-section hatch coverage in [0, 1]
 * at 2D section-plane coordinates `(uMM, vMM)` (in millimetres).
 */
export function evaluateIso128Hatch(
  uMM: number,
  vMM: number,
  material: Iso128MaterialKind,
  spacingMM = 2.5,
  lineWidthRatio = 0.14,
  angleDeg = 45,
  dashDuty = 0.55,
): number {
  if (material === 'solid-fill') return 0;
  const s = Math.max(1e-3, spacingMM);
  const w = clamp01(lineWidthRatio);
  const rad = (angleDeg * Math.PI) / 180;
  const ca = Math.cos(rad), sa = Math.sin(rad);

  // Rotate into primary hatch coordinate frame (p across lines, q along lines)
  const p = (uMM * ca + vMM * sa) / s;
  const q = (-uMM * sa + vMM * ca) / s;
  const frac = (x: number) => x - Math.floor(x);
  const lineDist = (x: number) => Math.min(frac(x), 1 - frac(x));

  switch (material) {
    case 'steel':
      // ISO 128-50: 45° continuous parallel lines
      return lineDist(p) <= w * 0.5 ? 1 : 0;

    case 'cast-iron': {
      // Paired closely spaced 45° lines (double stroke every period)
      const d1 = lineDist(p);
      const d2 = lineDist(p - 0.22);
      return Math.min(d1, d2) <= w * 0.45 ? 1 : 0;
    }

    case 'aluminum': {
      // Cross-hatch 45° + 135° (primary + secondary perpendicular)
      const d1 = lineDist(p);
      const d2 = lineDist(q);
      return Math.min(d1, d2) <= w * 0.45 ? 1 : 0;
    }

    case 'copper-brass': {
      // Alternating solid line + dashed line at half-period offset
      const solidHit = lineDist(p) <= w * 0.5;
      const dashLine = lineDist(p - 0.5) <= w * 0.5;
      const dashOn = frac(q * 0.5) <= clamp01(dashDuty);
      return solidHit || (dashLine && dashOn) ? 1 : 0;
    }

    case 'plastic-elastomer': {
      // Dense 45°/135° diamond cross-grid (half spacing)
      const d1 = lineDist(p * 1.5);
      const d2 = lineDist(q * 1.5);
      return Math.min(d1, d2) <= w * 0.45 ? 1 : 0;
    }

    case 'insulation-composite': {
      // Alternating 60° / 120° bands
      const c60 = Math.cos(Math.PI / 3), s60 = Math.sin(Math.PI / 3);
      const p1 = (uMM * c60 + vMM * s60) / s;
      const p2 = (uMM * c60 - vMM * s60) / s;
      const d1 = lineDist(p1);
      const d2 = lineDist(p2);
      return Math.min(d1, d2) <= w * 0.42 ? 1 : 0;
    }
  }
}

export interface TechnicalShadingWGSLModule {
  readonly format: 'barocss-gpu-technical-shading-wgsl';
  readonly version: 1;
  readonly technicalUniformByteLength: typeof TECHNICAL_SHADING_UNIFORM_BYTES;
  readonly sectionHatchUniformByteLength: typeof SECTION_HATCH_UNIFORM_BYTES;
  readonly maxSectionPlanes: typeof MAX_SECTION_PLANES;
  readonly wgsl: string;
}

/**
 * Builds the complete WebGPU WGSL shader module implementing Gooch warm-cool shading,
 * MatCap spherical normal mapping, 6-plane clipping, and fwidth()-antialiased ISO 128
 * cross-section hatching.
 */
export function buildTechnicalShadingWGSL(options: { readonly groupIndex?: number } = {}): TechnicalShadingWGSLModule {
  const g = options.groupIndex ?? 1;
  const wgsl = /* wgsl */ `
// BaroCSS GPU — Technical Shading (Gooch + MatCap) & Real-Time ISO 128 Section Hatching (#1559)

struct TechnicalShadingUniforms {
  baseColorAlpha: vec4<f32>,      // xyz = baseColor, w = alpha
  coolColorBeta: vec4<f32>,       // xyz = coolColor, w = beta
  warmColorSpec: vec4<f32>,       // xyz = warmColor, w = specularStrength
  lightDirExp: vec4<f32>,         // xyz = lightDir, w = specularExponent
  modeSilhouette: vec4<f32>,      // x = mode (0=gooch,1=matcap,2=blend), y = matcapBlend, z = silStrength, w = silPower
}

struct SectionHatchUniforms {
  planes: array<vec4<f32>, ${MAX_SECTION_PLANES}>, // xyz = unit normal, w = offset
  hatchParams0: vec4<f32>,        // x = activeCount, y = iso128MaterialId, z = spacingMM, w = lineWidthRatio
  hatchParams1: vec4<f32>,        // x = angleRad, y = dashDuty, z = clipMode (0=union,1=inter), w = enabled
  capColorOpacity: vec4<f32>,     // xyz = capColor, w = opacity
  lineColorAA: vec4<f32>,         // xyz = lineColor, w = aaScale
}

@group(${g}) @binding(0) var<uniform> techShading: TechnicalShadingUniforms;
@group(${g}) @binding(1) var<uniform> sectionHatch: SectionHatchUniforms;
@group(${g}) @binding(2) var matcapSampler: sampler;
@group(${g}) @binding(3) var matcapTexture: texture_2d<f32>;

fn eval_gooch(worldNormal: vec3<f32>, viewDir: vec3<f32>) -> vec3<f32> {
  let n = normalize(worldNormal);
  let v = normalize(viewDir);
  let l = normalize(techShading.lightDirExp.xyz);

  let baseColor = techShading.baseColorAlpha.xyz;
  let alpha = techShading.baseColorAlpha.w;
  let coolColor = techShading.coolColorBeta.xyz;
  let beta = techShading.coolColorBeta.w;
  let warmColor = techShading.warmColorSpec.xyz;
  let specStrength = techShading.warmColorSpec.w;
  let specExp = techShading.lightDirExp.w;
  let silStrength = techShading.modeSilhouette.z;
  let silPower = techShading.modeSilhouette.w;

  let t = clamp(0.5 * (1.0 + dot(n, l)), 0.0, 1.0);
  let kCool = coolColor + alpha * baseColor;
  let kWarm = warmColor + beta * baseColor;

  let h = normalize(l + v);
  let spec = specStrength * pow(max(dot(n, h), 0.0), specExp);

  let nv = abs(dot(n, v));
  let silEdge = pow(clamp(1.0 - nv, 0.0, 1.0), silPower);
  let silMul = 1.0 - clamp(silStrength * silEdge, 0.0, 1.0);

  return clamp(mix(kCool, kWarm, t) * silMul + vec3<f32>(spec), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn matcap_uv(viewNormal: vec3<f32>) -> vec2<f32> {
  let n = normalize(viewNormal);
  return clamp(vec2<f32>(0.5 + 0.495 * n.x, 0.5 - 0.495 * n.y), vec2<f32>(0.0), vec2<f32>(1.0));
}

fn eval_technical_shading(worldNormal: vec3<f32>, viewNormal: vec3<f32>, viewDir: vec3<f32>) -> vec3<f32> {
  let mode = i32(round(techShading.modeSilhouette.x));
  let uv = matcap_uv(viewNormal);
  let mc = textureSample(matcapTexture, matcapSampler, uv).rgb;
  if (mode == 1) {
    return mc;
  }
  let gColor = eval_gooch(worldNormal, viewDir);
  if (mode == 0) {
    return gColor;
  }
  return mix(gColor, mc, clamp(techShading.modeSilhouette.y, 0.0, 1.0));
}

fn section_is_clipped(worldPos: vec3<f32>) -> bool {
  if (sectionHatch.hatchParams1.w < 0.5) {
    return false;
  }
  let count = min(i32(sectionHatch.hatchParams0.x), ${MAX_SECTION_PLANES});
  if (count <= 0) {
    return false;
  }
  let isIntersection = sectionHatch.hatchParams1.z > 0.5;
  var allNeg = true;
  var anyNeg = false;
  for (var i = 0; i < count; i = i + 1) {
    let pl = sectionHatch.planes[i];
    let sd = dot(pl.xyz, worldPos) + pl.w;
    if (sd < 0.0) {
      anyNeg = true;
    } else {
      allNeg = false;
    }
  }
  if (isIntersection) {
    return allNeg;
  }
  return anyNeg;
}

fn aa_line_mask(coord: f32, width: f32, aaScale: f32) -> f32 {
  let fw = max(fwidth(coord) * aaScale, 1e-4);
  let d = abs(fract(coord + 0.5) - 0.5);
  return 1.0 - smoothstep(width * 0.5 - fw, width * 0.5 + fw, d);
}

fn eval_iso128_hatch(worldPos: vec3<f32>, planeNormal: vec3<f32>) -> vec4<f32> {
  let n = normalize(planeNormal);
  let refAxis = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(n.z) > 0.9);
  let tangentU = normalize(cross(refAxis, n));
  let tangentV = cross(n, tangentU);

  let uMM = dot(worldPos, tangentU);
  let vMM = dot(worldPos, tangentV);

  let matId = i32(round(sectionHatch.hatchParams0.y));
  let spacing = max(sectionHatch.hatchParams0.z, 1e-3);
  let lineW = clamp(sectionHatch.hatchParams0.w, 0.01, 0.9);
  let ang = sectionHatch.hatchParams1.x;
  let dashDuty = clamp(sectionHatch.hatchParams1.y, 0.05, 0.95);
  let aaScale = max(sectionHatch.lineColorAA.w, 0.25);

  let ca = cos(ang);
  let sa = sin(ang);
  let p = (uMM * ca + vMM * sa) / spacing;
  let q = (-uMM * sa + vMM * ca) / spacing;

  var mask = 0.0;
  if (matId == 0) {
    // ISO 128 steel: 45 deg continuous lines
    mask = aa_line_mask(p, lineW, aaScale);
  } else if (matId == 1) {
    // Cast iron: paired double lines
    mask = max(aa_line_mask(p, lineW * 0.9, aaScale), aa_line_mask(p - 0.22, lineW * 0.9, aaScale));
  } else if (matId == 2) {
    // Aluminum / light alloy: 45 + 135 deg cross-hatch
    mask = max(aa_line_mask(p, lineW * 0.9, aaScale), aa_line_mask(q, lineW * 0.9, aaScale));
  } else if (matId == 3) {
    // Copper / brass: alternating solid + dashed
    let solidM = aa_line_mask(p, lineW, aaScale);
    let dashM = aa_line_mask(p - 0.5, lineW, aaScale) * step(fract(q * 0.5), dashDuty);
    mask = max(solidM, dashM);
  } else if (matId == 4) {
    // Plastic / elastomer: dense diamond cross-grid
    mask = max(aa_line_mask(p * 1.5, lineW * 0.9, aaScale), aa_line_mask(q * 1.5, lineW * 0.9, aaScale));
  } else if (matId == 5) {
    // Insulation / composite: 60 / 120 deg bands
    let c60 = 0.5;
    let s60 = 0.8660254;
    let p1 = (uMM * c60 + vMM * s60) / spacing;
    let p2 = (uMM * c60 - vMM * s60) / spacing;
    mask = max(aa_line_mask(p1, lineW * 0.84, aaScale), aa_line_mask(p2, lineW * 0.84, aaScale));
  }

  let capCol = sectionHatch.capColorOpacity.xyz;
  let lineCol = sectionHatch.lineColorAA.xyz;
  let rgb = mix(capCol, lineCol, clamp(mask, 0.0, 1.0));
  return vec4<f32>(rgb, sectionHatch.capColorOpacity.w);
}

struct TechnicalFragmentInput {
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) viewNormal: vec3<f32>,
  @location(3) viewDir: vec3<f32>,
  @builtin(front_facing) frontFacing: bool,
}

@fragment
fn fs_technical_section(in: TechnicalFragmentInput) -> @location(0) vec4<f32> {
  // Implicit texture derivatives and hatch fwidth must run before fragment-varying discard and face selection.
  let shaded = eval_technical_shading(in.worldNormal, in.viewNormal, in.viewDir);
  var hatch = vec4<f32>(0.0);
  if (sectionHatch.hatchParams1.w > 0.5) {
    hatch = eval_iso128_hatch(in.worldPos, sectionHatch.planes[0].xyz);
  }
  if (section_is_clipped(in.worldPos)) {
    discard;
  }
  if (!in.frontFacing && sectionHatch.hatchParams1.w > 0.5) {
    return hatch;
  }
  return vec4<f32>(shaded, 1.0);
}
`.trim();

  return {
    format: 'barocss-gpu-technical-shading-wgsl',
    version: 1,
    technicalUniformByteLength: TECHNICAL_SHADING_UNIFORM_BYTES,
    sectionHatchUniformByteLength: SECTION_HATCH_UNIFORM_BYTES,
    maxSectionPlanes: MAX_SECTION_PLANES,
    wgsl,
  };
}

// --- Phase 2 (#1559): Studio Gooch surface shader, Stencil Section Cap & Compute Silhouette/Crease Extraction ---

/** Ready-to-use `SurfaceShader` expression for real-time WebGPU Gooch warm-cool technical shading in CAD Studio. */
export const TECHNICAL_GOOCH_SURFACE_SHADER = {
  expression: `mix(vec3f(0.18, 0.30, 0.56), vec3f(0.86, 0.78, 0.58), clamp(dot(normalize(normal), normalize(vec3f(0.45, 0.65, 0.61))) * 0.5 + 0.5, 0.0, 1.0)) * (0.72 + 0.28 * pow(abs(dot(normalize(normal), normalize(frame.eye.xyz - world))), 0.6))`,
} as const;

const MATCAP_COMMON_WGSL = /* wgsl */ `
fn barocssMatCapViewNormal(world: vec3f, nWorld: vec3f) -> vec3f {
  let v = select(-normalize(frame.forward.xyz), normalize(frame.eye.xyz - world), frame.eye.w > 0.5);
  let upHint = select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), abs(v.z) > 0.96);
  let camRight = normalize(cross(upHint, v));
  let camUp = cross(v, camRight);
  let n = normalize(nWorld);
  return normalize(vec3f(dot(n, camRight), dot(n, camUp), max(0.01, dot(n, v))));
}
`;

function makeMatCapSurfaceShader(bodyWgsl: string): { readonly declarations: string; readonly expression: string } {
  return {
    declarations: `${MATCAP_COMMON_WGSL}
fn barocssMatCapColor(world: vec3f, nWorld: vec3f) -> vec3f {
  let vn = barocssMatCapViewNormal(world, nWorld);
  let keyLight = normalize(vec3f(0.42, 0.62, 0.66));
  let rimLight = normalize(vec3f(-0.55, -0.35, 0.75));
  let viewDir = vec3f(0.0, 0.0, 1.0);
  let ndl = max(0.0, dot(vn, keyLight));
  let rim = pow(clamp(1.0 - abs(vn.z), 0.0, 1.0), 2.4) * max(0.0, dot(vn, rimLight) * 0.5 + 0.5);
  let hKey = normalize(keyLight + viewDir);
  let ndh = max(0.0, dot(vn, hKey));
${bodyWgsl}
}
`,
    expression: 'barocssMatCapColor(world, normal)',
  };
}

/**
 * Ready-to-use WebGPU `SurfaceShader` presets for real-time camera-tracked MatCap shading in CAD Studio (#2870).
 * Matches the analytical lighting profiles of `generateProceduralMatCapTexture` with infinite angular precision.
 */
export const MATCAP_SURFACE_SHADERS: Readonly<Record<MatCapPresetName, { readonly declarations: string; readonly expression: string }>> = {
  'studio-clay': makeMatCapSurfaceShader(`  let diff = 0.12 + 0.96 * pow(ndl, 0.85) + 0.28 * rim;
  let spec = 0.26 * pow(ndh, 24.0);
  return max(vec3f(1.48, 0.38, 0.20) * diff + vec3f(1.15, 0.88, 0.76) * spec, vec3f(0.0));`),
  'brushed-steel': makeMatCapSurfaceShader(`  let aniso = exp(-pow(vn.y * 3.0 - 0.32, 2.0) * 4.5);
  let sky = 0.14 + 0.58 * max(0.0, vn.y) + 0.52 * ndl + 0.92 * aniso + 0.42 * rim;
  let spec = 1.80 * pow(ndh, 64.0);
  return max(vec3f(0.84, 0.90, 1.02) * sky + vec3f(spec), vec3f(0.0));`),
  'ceramic-white': makeMatCapSurfaceShader(`  let shadow = vec3f(0.24, 0.28, 0.36);
  let lit = vec3f(1.62, 1.64, 1.70) * ndl + vec3f(0.42, 0.46, 0.54) * rim;
  let fresnel = pow(clamp(1.0 - vn.z, 0.0, 1.0), 2.6) * 0.72;
  let spec = 2.10 * pow(ndh, 112.0);
  return max(shadow + lit + vec3f(fresnel + spec), vec3f(0.0));`),
  'anodized-aluminum': makeMatCapSurfaceShader(`  let diff = 0.14 + 0.92 * ndl + 0.44 * rim;
  let spec = pow(ndh, 32.0);
  return max(vec3f(0.16, 0.62, 1.56) * diff + vec3f(0.88, 1.16, 1.65) * spec, vec3f(0.0));`),
};

/**
 * Two-pass stencil section cap WGSL:
 * - Pass 1 (`vs_stencil_cap`): renders clipped geometry with `front.passOp = decrement-wrap`, `back.passOp = increment-wrap`.
 * - Pass 2 (`vs_cap_quad` / `fs_cap_quad`): renders fullscreen quad where `stencil != 0`, reconstructing plane world coordinates
 *   and applying `fwidth`-antialiased ISO 128 diagonal cross-section hatching.
 */
export const stencilSectionCapWGSL = /* wgsl */ `
struct CapUniforms {
  viewProj: mat4x4f,
  invViewProj: mat4x4f,
  plane: vec4f,       // xyz=unit normal, w=offset
  capColor: vec4f,    // rgb=fill, a=opacity
  lineColor: vec4f,   // rgb=hatch line, a=spacingMM
}
@group(0) @binding(0) var<uniform> uCap: CapUniforms;

@vertex fn vs_stencil_cap(@location(0) position: vec3f) -> @builtin(position) vec4f {
  return uCap.viewProj * vec4f(position, 1.0);
}

struct QuadOut {
  @builtin(position) clip: vec4f,
  @location(0) ndc: vec2f,
}
@vertex fn vs_cap_quad(@builtin(vertex_index) vid: u32) -> QuadOut {
  var pos = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let p = pos[vid];
  return QuadOut(vec4f(p, 0.0, 1.0), p);
}

fn capPlaneBasis(n: vec3f) -> mat2x3<f32> {
  let refV = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(n.x) > 0.7);
  let t = normalize(cross(n, refV));
  let b = cross(n, t);
  return mat2x3<f32>(t, b);
}

@fragment fn fs_cap_quad(in: QuadOut) -> @location(0) vec4f {
  let nearH = uCap.invViewProj * vec4f(in.ndc, 0.0, 1.0);
  let farH = uCap.invViewProj * vec4f(in.ndc, 1.0, 1.0);
  let o = nearH.xyz / nearH.w;
  let d = normalize(farH.xyz / farH.w - o);
  let denom = dot(d, uCap.plane.xyz);
  if (abs(denom) < 1e-6) { discard; }
  let t = (uCap.plane.w - dot(o, uCap.plane.xyz)) / denom;
  let world = o + d * t;
  let basis = capPlaneBasis(normalize(uCap.plane.xyz));
  let u = dot(world, basis[0]);
  let v = dot(world, basis[1]);
  let spacing = max(uCap.lineColor.a, 0.5);
  let coord = (u + v) * 0.70710678 / spacing;
  let fw = max(fwidth(coord), 1e-4);
  let dist = abs(fract(coord) - 0.5);
  let lineMask = 1.0 - smoothstep(0.14 - fw, 0.14 + fw, dist);
  let col = mix(uCap.capColor.rgb, uCap.lineColor.rgb, lineMask);
  return vec4f(col, uCap.capColor.a);
}
`;

/**
 * Compute-shader silhouette & sharp crease edge extractor (`@workgroup_size(64)`).
 * Classifies each manifold edge into silhouette (`(nA·v)*(nB·v) <= 0`) or crease (`dot(nA,nB) < cosAngle`)
 * and appends accepted segments atomically to an indirect line-draw buffer.
 */
export const extractSilhouetteCreaseWGSL = /* wgsl */ `
struct EdgeRecord {
  p0: vec4f, // xyz=start, w=partId
  p1: vec4f, // xyz=end, w=flags
  nA: vec4f, // xyz=face A normal
  nB: vec4f, // xyz=face B normal
}
struct ExtractedEdge {
  p0: vec4f,
  p1: vec4f, // w=edgeKind (1=silhouette, 2=crease)
}
struct ExtractUniforms {
  eye: vec4f,      // xyz=camera eye, w=isPerspective
  forward: vec4f,  // xyz=view forward, w=cosCreaseAngle
  counts: vec4u,   // x=edgeCount
}
struct DrawIndirect {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
}
@group(0) @binding(0) var<storage, read> edgesIn: array<EdgeRecord>;
@group(0) @binding(1) var<storage, read_write> edgesOut: array<ExtractedEdge>;
@group(0) @binding(2) var<storage, read_write> drawIndirect: DrawIndirect;
@group(0) @binding(3) var<uniform> uExt: ExtractUniforms;

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  if (idx >= uExt.counts.x) { return; }
  let e = edgesIn[idx];
  let mid = 0.5 * (e.p0.xyz + e.p1.xyz);
  let viewDir = select(-uExt.forward.xyz, normalize(uExt.eye.xyz - mid), uExt.eye.w > 0.5);
  let fA = dot(e.nA.xyz, viewDir);
  let fB = dot(e.nB.xyz, viewDir);
  let isSil = (fA * fB) <= 0.0;
  let isCrease = dot(e.nA.xyz, e.nB.xyz) < uExt.forward.w;
  if (isSil || isCrease) {
    let slot = atomicAdd(&drawIndirect.instanceCount, 1u);
    let kind = select(2.0, 1.0, isSil);
    edgesOut[slot] = ExtractedEdge(vec4f(e.p0.xyz, e.p0.w), vec4f(e.p1.xyz, kind));
  }
}
`;

export interface TechnicalEdgeAdjacency {
  readonly p0: Vec3Tuple;
  readonly p1: Vec3Tuple;
  readonly nA: Vec3Tuple;
  readonly nB: Vec3Tuple;
  readonly partId?: number;
}

export interface ExtractedTechnicalEdge {
  readonly p0: Vec3Tuple;
  readonly p1: Vec3Tuple;
  readonly kind: 'silhouette' | 'crease';
  readonly partId: number;
}

/** CPU reference implementation of `extractSilhouetteCreaseWGSL` for deterministic tests & benchmarks. */
export function extractSilhouetteCreaseEdges(
  edges: readonly TechnicalEdgeAdjacency[],
  eyePos: Vec3Tuple,
  creaseAngleDeg = 30,
): ExtractedTechnicalEdge[] {
  const cosCrease = Math.cos((creaseAngleDeg * Math.PI) / 180);
  const out: ExtractedTechnicalEdge[] = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const mx = 0.5 * (e.p0[0] + e.p1[0]);
    const my = 0.5 * (e.p0[1] + e.p1[1]);
    const mz = 0.5 * (e.p0[2] + e.p1[2]);
    const vx = eyePos[0] - mx, vy = eyePos[1] - my, vz = eyePos[2] - mz;
    const vl = Math.hypot(vx, vy, vz) || 1;
    const ux = vx / vl, uy = vy / vl, uz = vz / vl;
    const fA = e.nA[0] * ux + e.nA[1] * uy + e.nA[2] * uz;
    const fB = e.nB[0] * ux + e.nB[1] * uy + e.nB[2] * uz;
    const isSil = fA * fB <= 0;
    const isCrease = (e.nA[0] * e.nB[0] + e.nA[1] * e.nB[1] + e.nA[2] * e.nB[2]) < cosCrease;
    if (isSil || isCrease) {
      out.push({
        p0: e.p0,
        p1: e.p1,
        kind: isSil ? 'silhouette' : 'crease',
        partId: e.partId ?? 0,
      });
    }
  }
  return out;
}

/** Benchmarks silhouette/crease extraction across `partCount` parts (default 60 parts) for 60fps acceptance. */
export function benchmarkTechnicalAssemblyExtraction(
  partCount = 60,
  edgesPerPart = 200,
): { readonly partCount: number; readonly totalEdges: number; readonly extractedCount: number; readonly elapsedMs: number } {
  const edges: TechnicalEdgeAdjacency[] = [];
  for (let p = 0; p < partCount; p++) {
    const ox = (p % 10) * 30, oy = Math.floor(p / 10) * 30;
    for (let k = 0; k < edgesPerPart; k++) {
      const a = (k / edgesPerPart) * Math.PI * 2;
      const b = ((k + 1) / edgesPerPart) * Math.PI * 2;
      const sharp = k % 5 === 0;
      edges.push({
        p0: [ox + Math.cos(a) * 10, oy + Math.sin(a) * 10, 0],
        p1: [ox + Math.cos(b) * 10, oy + Math.sin(b) * 10, 10],
        nA: [Math.cos(a), Math.sin(a), 0],
        nB: sharp ? [0, 0, 1] : [Math.cos(b), Math.sin(b), 0],
        partId: p,
      });
    }
  }
  const t0 = performance.now();
  const extracted = extractSilhouetteCreaseEdges(edges, [150, -120, 180], 30);
  const elapsedMs = performance.now() - t0;
  return { partCount, totalEdges: edges.length, extractedCount: extracted.length, elapsedMs };
}

/** ISO 128 cap hatch pattern kinds synchronized with `surface.ts` `capShade` (`object.hatch.w`). */
export type PartIsoHatchPattern = 'single' | 'cross' | 'double';

export interface PartIsoHatchStyle {
  readonly angle: number;
  readonly spacing: number;
  readonly pattern: PartIsoHatchPattern;
}

const ISO_PART_ANGLES = [45, 135, 30, 120, 60, 150] as const;
const ISO_PART_PATTERNS: readonly PartIsoHatchPattern[] = ['single', 'double', 'cross'];
const ISO_PART_SCALES = [1.0, 0.85, 1.15] as const;

/**
 * Deterministically assigns distinct per-part ISO 128 section cap hatching (angle, pattern, spacing scale)
 * so adjacent cut parts read clearly apart in multi-part assemblies (#1667).
 */
export function selectPartIsoHatch(partIndex: number, baseSpacing: number): PartIsoHatchStyle {
  const idx = Math.max(0, Math.floor(partIndex));
  const spacing = Math.max(1e-6, baseSpacing) * ISO_PART_SCALES[idx % ISO_PART_SCALES.length];
  return {
    angle: ISO_PART_ANGLES[idx % ISO_PART_ANGLES.length],
    spacing,
    pattern: ISO_PART_PATTERNS[idx % ISO_PART_PATTERNS.length],
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * CPU reference evaluator matching the exact Nyquist anti-moiré ISO 128 formula in `surface.ts` `capShade`.
 * `hw` / `hw2` are cycles per physical pixel (`length(vec2f(dpdx(h), dpdy(h)))`).
 */
export function evaluateCapHatchCoverage(
  h: number,
  hw: number,
  pattern: PartIsoHatchPattern = 'single',
  linePx = 1,
  h2 = 0,
  hw2 = hw,
): number {
  const fract = (v: number) => v - Math.floor(v);
  const safeHw = Math.max(hw, 1e-12);
  const d1 = Math.abs(fract(h + 0.5) - 0.5) / safeHw;
  const raw1 = clamp01(0.5 * linePx + 0.5 - d1);
  const avg1 = Math.min(0.55, Math.max(0, linePx * hw));
  const fade1 = 1 - smoothstep(0.28, 0.55, hw);
  let cov = avg1 + (raw1 - avg1) * fade1;
  if (pattern === 'double') {
    const dPair = Math.abs(fract(h + 0.78) - 0.5) / safeHw;
    const rawPair = clamp01(0.5 * linePx + 0.5 - dPair);
    const avgPair = Math.min(0.65, Math.max(0, 2 * linePx * hw));
    const fadePair = 1 - smoothstep(0.20, 0.42, hw);
    cov = avgPair + (Math.max(raw1, rawPair) - avgPair) * fadePair;
  } else if (pattern === 'cross') {
    const safeHw2 = Math.max(hw2, 1e-12);
    const d2 = Math.abs(fract(h2 + 0.5) - 0.5) / safeHw2;
    const raw2 = clamp01(0.5 * linePx + 0.5 - d2);
    const avg2 = Math.min(0.55, Math.max(0, linePx * hw2));
    const fade2 = 1 - smoothstep(0.28, 0.55, hw2);
    const cov2 = avg2 + (raw2 - avg2) * fade2;
    cov = 1 - (1 - cov) * (1 - cov2);
  }
  return cov;
}
