/**
 * Leaf material helpers for `ArenaStudioRenderer` (`studio-preview.ts`):
 * - ACES / sRGB conversion LUTs for linear-space glass compositing
 * - Lightweight world-space procedural surface finish modulation
 * - Optical glass Schlick Fresnel + thin-film anti-reflective tint helpers
 */

export const SRGB_TO_LINEAR_LUT: Float32Array = /*#__PURE__*/ (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    lut[i] = Math.pow(i / 255, 2.2);
  }
  return lut;
})();

const LUT_SIZE = 4096;
const LUT_MAX_LINEAR = 2.5;

export function toneMapAcesLinear(linear: number): number {
  if (!(linear > 0)) return 0;
  if (!Number.isFinite(linear)) return 1;
  const v = (linear * (2.51 * linear + 0.03)) / (linear * (2.43 * linear + 0.59) + 0.14);
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

const ACES_SRGB_LUT: Uint8Array = /*#__PURE__*/ (() => {
  const lut = new Uint8Array(LUT_SIZE);
  for (let i = 0; i < LUT_SIZE; i++) {
    const x = (i / (LUT_SIZE - 1)) * LUT_MAX_LINEAR;
    const mapped = toneMapAcesLinear(x);
    lut[i] = Math.min(255, Math.max(0, Math.round(Math.pow(mapped, 1 / 2.2) * 255)));
  }
  return lut;
})();

export function toneMapAcesSrgb(linear: number): number {
  if (!(linear > 0)) return 0;
  if (linear >= LUT_MAX_LINEAR) return ACES_SRGB_LUT[LUT_SIZE - 1];
  return ACES_SRGB_LUT[((linear * ((LUT_SIZE - 1) / LUT_MAX_LINEAR)) + 0.5) | 0];
}

export interface HdrSrgbOut {
  r: number;
  g: number;
  b: number;
}

/**
 * Chroma-preserving hybrid ACES tone-mapper: matches fast per-channel `toneMapAcesSrgb`
 * for standard PBR pixels (`<= 0.85`) while preserving vivid hue/saturation on high-energy
 * HDR emissive colors (e.g. `#ff7a14` at `emissive_strength=8` stays glowing orange rather
 * than clipping to desaturated lemon yellow/peach).
 */
export function toneMapHdrRgb(r: number, g: number, b: number, out: HdrSrgbOut): void {
  const cr0 = r === Infinity ? 1e6 : Number.isFinite(r) && r > 0 ? r : 0;
  const cg0 = g === Infinity ? 1e6 : Number.isFinite(g) && g > 0 ? g : 0;
  const cb0 = b === Infinity ? 1e6 : Number.isFinite(b) && b > 0 ? b : 0;
  const peak = cr0 > cg0 ? (cr0 > cb0 ? cr0 : cb0) : (cg0 > cb0 ? cg0 : cb0);
  if (!(peak > 0.85)) {
    out.r = toneMapAcesSrgb(cr0);
    out.g = toneMapAcesSrgb(cg0);
    out.b = toneMapAcesSrgb(cb0);
    return;
  }
  const ar = toneMapAcesLinear(cr0);
  const ag = toneMapAcesLinear(cg0);
  const ab = toneMapAcesLinear(cb0);

  const minC = cr0 < cg0 ? (cr0 < cb0 ? cr0 : cb0) : (cg0 < cb0 ? cg0 : cb0);
  const sat = (peak - minC) / peak;
  const mappedPeak = toneMapAcesLinear(peak);
  const invPeak = mappedPeak / peak;
  const chromaR = cr0 * invPeak;
  const chromaG = cg0 * invPeak;
  const chromaB = cb0 * invPeak;

  const hdrRamp = smoothstep(0.85, 2.0, peak);
  const keepChroma = sat * hdrRamp * 0.56;
  const mr = ar + (chromaR - ar) * keepChroma;
  const mg = ag + (chromaG - ag) * keepChroma;
  const mb = ab + (chromaB - ab) * keepChroma;
  out.r = linearToSrgbByte(mr);
  out.g = linearToSrgbByte(mg);
  out.b = linearToSrgbByte(mb);
}

export function linearToSrgbByte(v: number): number {
  if (!(v > 0)) return 0;
  if (v >= 1) return 255;
  return Math.min(255, Math.max(0, Math.round(Math.pow(v, 1 / 2.2) * 255)));
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export type NormalizedCpuFinishKind =
  | 'straight_knurl'
  | 'knurled'
  | 'brushed_metal'
  | 'leather_grain'
  | 'bead_blasted'
  | 'carbon_weave'
  | 'cast_grain'
  | 'wire_mesh'
  | 'wood_grain'
  | 'turned';

export interface ResolvedCpuFinish {
  readonly kind: NormalizedCpuFinishKind;
  readonly scale: number;
  readonly strength: number;
  readonly hasExplicitAxis: boolean;
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly ux: number;
  readonly uy: number;
  readonly uz: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly ox: number;
  readonly oy: number;
  readonly oz: number;
}

export interface FinishEvalOutput {
  nx: number;
  ny: number;
  nz: number;
  albedoScale: number;
  roughness: number;
  aniso: number;
  alongX: number;
  alongY: number;
  alongZ: number;
}

export interface StudioEnvSample {
  r: number;
  g: number;
  b: number;
}

export interface ThinFilmOutput {
  r: number;
  g: number;
  b: number;
  sheen: number;
}

const DEFAULT_FINISH_SCALE: Readonly<Record<NormalizedCpuFinishKind, number>> = {
  straight_knurl: 0.95,
  knurled: 1.7,
  brushed_metal: 0.32,
  leather_grain: 0.54,
  bead_blasted: 0.22,
  carbon_weave: 2.0,
  cast_grain: 0.9,
  wire_mesh: 1.6,
  wood_grain: 0.8,
  turned: 0.35,
};

const DEFAULT_FINISH_STRENGTH: Readonly<Record<NormalizedCpuFinishKind, number>> = {
  straight_knurl: 0.78,
  knurled: 0.85,
  brushed_metal: 0.72,
  leather_grain: 0.52,
  bead_blasted: 0.42,
  carbon_weave: 0.85,
  cast_grain: 0.68,
  wire_mesh: 0.8,
  wood_grain: 0.78,
  turned: 0.82,
};

function normalizeFinishKind(raw?: string | null): NormalizedCpuFinishKind | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  switch (key) {
    case 'straight_knurl':
      return 'straight_knurl';
    case 'knurled':
      return 'knurled';
    case 'brushed_metal':
    case 'brushed':
    case 'machined':
      return 'brushed_metal';
    case 'leather_grain':
      return 'leather_grain';
    case 'bead_blasted':
    case 'blasted':
      return 'bead_blasted';
    case 'carbon_weave':
      return 'carbon_weave';
    case 'cast_grain':
    case 'cast':
    case 'sand-cast':
      return 'cast_grain';
    case 'wire_mesh':
      return 'wire_mesh';
    case 'wood_grain':
      return 'wood_grain';
    case 'turned':
      return 'turned';
    default:
      return null;
  }
}

export function resolveCpuFinish(
  rawKind?: string | null,
  rawScale?: number,
  rawStrength?: number,
  rawAxis?: readonly [number, number, number],
  rawOrigin?: readonly [number, number, number],
): ResolvedCpuFinish | null {
  const kind = normalizeFinishKind(rawKind);
  if (!kind) return null;
  const strength = rawStrength !== undefined && Number.isFinite(rawStrength)
    ? clamp01(rawStrength)
    : DEFAULT_FINISH_STRENGTH[kind];
  if (strength <= 1e-4) return null;
  const scale = rawScale !== undefined && Number.isFinite(rawScale) && rawScale > 1e-4
    ? rawScale
    : DEFAULT_FINISH_SCALE[kind];

  let hasExplicitAxis = false;
  let ax = 0;
  let ay = 0;
  let az = 1;
  if (rawAxis && rawAxis.length === 3) {
    const rx = rawAxis[0];
    const ry = rawAxis[1];
    const rz = rawAxis[2];
    if (Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rz)) {
      const len = Math.hypot(rx, ry, rz);
      if (len > 1e-9) {
        ax = rx / len;
        ay = ry / len;
        az = rz / len;
        hasExplicitAxis = true;
      }
    }
  }

  let ox = 0;
  let oy = 0;
  let oz = 0;
  if (rawOrigin && rawOrigin.length === 3) {
    if (Number.isFinite(rawOrigin[0]) && Number.isFinite(rawOrigin[1]) && Number.isFinite(rawOrigin[2])) {
      ox = rawOrigin[0];
      oy = rawOrigin[1];
      oz = rawOrigin[2];
    }
  }

  // Orthonormal (u, v) frame perpendicular to axis a (matches crossAxis in material-layer.ts).
  const refX = Math.abs(ax) > 0.7 ? 0 : 1;
  const refY = Math.abs(ax) > 0.7 ? 1 : 0;
  let ux = ay * 0 - az * refY;
  let uy = az * refX - ax * 0;
  let uz = ax * refY - ay * refX;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = ay * uz - az * uy;
  const vy = az * ux - ax * uz;
  const vz = ax * uy - ay * ux;

  return { kind, scale, strength, hasExplicitAxis, ax, ay, az, ux, uy, uz, vx, vy, vz, ox, oy, oz };
}

export function resolveOpacity(raw?: number): number {
  return raw !== undefined && Number.isFinite(raw) ? clamp01(raw) : 1;
}

export function resolveTransmission(raw?: number): number {
  return raw !== undefined && Number.isFinite(raw) ? clamp01(raw) : 0;
}

export function resolveIor(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return 1.5;
  return raw < 1 ? 1 : raw > 3 ? 3 : raw;
}

export function resolveFilm(raw?: number): number {
  return raw !== undefined && Number.isFinite(raw) ? clamp01(raw) : 0;
}

export function isTransparentParams(opacity: number, transmission: number): boolean {
  return opacity < 0.999 || transmission > 0.01;
}

export function applyThinFilmTint(film: number, ndotv: number, out: ThinFilmOutput): void {
  if (film <= 1e-4) {
    out.r = 1;
    out.g = 1;
    out.b = 1;
    out.sheen = 0;
    return;
  }
  const om = 1 - clamp01(ndotv);
  const f = film * (0.25 + 0.55 * om * om);
  out.r = Math.max(0.35, 1 - 0.52 * f);
  out.g = 1 + 0.1 * f;
  out.b = 1 + 0.56 * f;
  out.sheen = film * (0.28 + 0.55 * om * om);
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hash3(ix: number, iy: number, iz: number): number {
  let h = (Math.imul(ix | 0, 1597334673) ^ Math.imul(iy | 0, 3812015801) ^ Math.imul(iz | 0, 2798796415)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 1597334673) >>> 0;
  return (h >>> 8) * (1 / 16777216);
}

function vnoise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);

  const x00 = n000 + (n100 - n000) * ux;
  const x10 = n010 + (n110 - n010) * ux;
  const x01 = n001 + (n101 - n001) * ux;
  const x11 = n011 + (n111 - n011) * ux;
  const y0 = x00 + (x10 - x00) * uy;
  const y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}

function hash2x(ix: number, iy: number): number {
  let h = (Math.imul(ix | 0, 1597334673) ^ Math.imul(iy | 0, 3812015801)) >>> 0;
  h = Math.imul(h, 2798796415) >>> 0;
  return (h >>> 8) * (1 / 16777216);
}

function hash2y(ix: number, iy: number): number {
  let h = (Math.imul(ix | 0, 3812015801) ^ Math.imul(iy | 0, 1597334673)) >>> 0;
  h = Math.imul(h, 1597334673) >>> 0;
  return (h >>> 8) * (1 / 16777216);
}

function knurlHeight2D(u: number, v: number): number {
  const d1 = Math.abs(fract(u + v) - 0.5) * 2;
  const d2 = Math.abs(fract(u - v) - 0.5) * 2;
  return d1 < d2 ? d1 : d2;
}

function leatherHeight2D(u: number, v: number): { h: number; crevice: number } {
  const cx = Math.floor(u);
  const cy = Math.floor(v);
  const fx = u - cx;
  const fy = v - cy;
  let d1 = 8;
  let d2 = 8;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const ox = cx + dx;
      const oy = cy + dy;
      const rx = dx + 0.15 + 0.7 * hash2x(ox, oy) - fx;
      const ry = dy + 0.15 + 0.7 * hash2y(ox, oy) - fy;
      const d = rx * rx + ry * ry;
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  const r1 = Math.sqrt(d1);
  const r2 = Math.sqrt(d2);
  const crevice = smoothstep(0, 0.28, r2 - r1);
  const dome = Math.sqrt(clamp01(1 - r1 * r1 * 1.65));
  return { h: clamp01(dome * (0.48 + 0.52 * crevice)), crevice };
}

function twillHeight2D(u: number, v: number): { h: number; albedo: number } {
  const cx = Math.floor(u);
  const cy = Math.floor(v);
  const fu = u - cx;
  const fv = v - cy;
  const parity = (cx + cy) & 3;
  const isWarp = parity < 2 ? 1 : 0;
  const along = isWarp ? fu : fv;
  const across = isWarp ? fv : fu;
  const arch = Math.sin(Math.PI * clamp01(across));
  const swell = 0.62 + 0.38 * Math.sin(Math.PI * clamp01(along));
  const seamX = smoothstep(0, 0.1, Math.min(fu, 1 - fu));
  const seamY = smoothstep(0, 0.1, Math.min(fv, 1 - fv));
  const edge = seamX * seamY;
  const h = (0.2 + 0.8 * arch * swell) * (0.62 + 0.38 * edge);
  const towShade = (isWarp ? 1.15 : 0.75) * (0.88 + 0.18 * swell) * (0.88 + 0.12 * edge);
  return { h: clamp01(h), albedo: Math.min(1.18, Math.max(0.72, towShade)) };
}

function wireMesh2D(u: number, v: number): { h: number; albedo: number } {
  const cx = Math.floor(u);
  const cy = Math.floor(v);
  const fu = u - cx;
  const fv = v - cy;
  const du = Math.abs(fu - 0.5);
  const dv = Math.abs(fv - 0.5);
  const wireHalf = 0.24;
  const inU = du < wireHalf ? Math.sqrt(Math.max(0, 1 - (du / wireHalf) * (du / wireHalf))) : 0;
  const inV = dv < wireHalf ? Math.sqrt(Math.max(0, 1 - (dv / wireHalf) * (dv / wireHalf))) : 0;
  const overU = ((cx + cy) & 1) === 0;
  const crestU = inU * (0.72 + 0.28 * Math.sin(Math.PI * clamp01(fv)));
  const crestV = inV * (0.72 + 0.28 * Math.sin(Math.PI * clamp01(fu)));
  const h = overU ? Math.max(crestU, crestV * 0.72) : Math.max(crestV, crestU * 0.72);
  if (h <= 0.02) {
    return { h: 0, albedo: 0.42 };
  }
  return { h: clamp01(h), albedo: 0.72 + 0.44 * h };
}

function writePerturbedNormal(
  wnX: number,
  wnY: number,
  wnZ: number,
  px: number,
  py: number,
  pz: number,
  out: FinishEvalOutput,
): void {
  const candX = wnX + px;
  const candY = wnY + py;
  const candZ = wnZ + pz;
  const len = Math.hypot(candX, candY, candZ);
  if (len > 1e-6) {
    const nx = candX / len;
    const ny = candY / len;
    const nz = candZ / len;
    if (nx * wnX + ny * wnY + nz * wnZ >= 0.05) {
      out.nx = nx;
      out.ny = ny;
      out.nz = nz;
      return;
    }
  }
  out.nx = wnX;
  out.ny = wnY;
  out.nz = wnZ;
}

/** Projects a 2D tangent perturbation `(du, dv)` onto the dominant triplanar plane of `gn`. */
function dominantPlaneFrame(gnX: number, gnY: number, gnZ: number): 0 | 1 | 2 {
  const ax = Math.abs(gnX);
  const ay = Math.abs(gnY);
  const az = Math.abs(gnZ);
  if (ax >= ay && ax >= az) return 0; // YZ plane
  if (ay >= az) return 1; // XZ plane
  return 2; // XY plane
}

/** Burley anisotropic GGX NDF matching `@barocss/gpu` (`material-layer.ts`). */
export function ggxAniso(
  nx: number,
  ny: number,
  nz: number,
  hx: number,
  hy: number,
  hz: number,
  tx: number,
  ty: number,
  tz: number,
  alpha: number,
  aniso: number,
): number {
  const bx = ny * tz - nz * ty;
  const by = nz * tx - nx * tz;
  const bz = nx * ty - ny * tx;
  const at = Math.max(alpha * (1 - aniso), 0.004);
  const ab = Math.max(alpha * (1 + aniso), 0.004);
  const x = (tx * hx + ty * hy + tz * hz) / at;
  const y = (bx * hx + by * hy + bz * hz) / ab;
  const z = nx * hx + ny * hy + nz * hz;
  if (z <= 0) return 0;
  const d = x * x + y * y + z * z;
  return 1 / (Math.PI * at * ab * d * d);
}

/**
 * Analytical studio softbox + dark horizon environment reflection sampler (zero allocations).
 * Gives mirror chrome (`roughness <= 0.12`) crisp dark/bright studio reflection bands while
 * smoothly blurring to broad satin reflections on brushed/turned metals.
 */
export function sampleStudioEnv(
  rx: number,
  ry: number,
  rz: number,
  roughness: number,
  darkTheme: boolean,
  out: StudioEnvSample,
): void {
  const sharp = clamp01(1 - roughness * 1.15);
  const ultraSharp = clamp01((0.18 - roughness) / 0.16);
  const blur = roughness * roughness;

  // Base vertical studio gradient: overhead light dome, deep negative-fill horizon belt, studio table sweep.
  const skyBand = smoothstep(0.08 - blur * 0.25, 0.72 + blur * 0.15, rz);
  const horizonDark = 1 - smoothstep(0.0, 0.24 + blur * 0.42, Math.abs(rz + 0.04));
  const floorBand = smoothstep(-0.08 + blur * 0.2, -0.58, rz);

  let lum = darkTheme
    ? (0.14 + 0.42 * skyBand + 0.09 * floorBand) * (1 - (0.72 + 0.10 * ultraSharp) * sharp * horizonDark)
    : (0.26 + 0.68 * skyBand + 0.22 * floorBand) * (1 - (0.78 + 0.10 * ultraSharp) * sharp * horizonDark);

  // Overhead primary softbox panel with crisp diagonal dark studio baffle split so flat mirror-chrome tops
  // and glossy black ceramic tops show unmistakable studio reflection contrast.
  const diagSplit = rx * 0.62 - ry * 0.78;
  const overBaffle = smoothstep(-0.14 - blur * 0.35, 0.16 + blur * 0.35, diagSplit);
  const overStrip = smoothstep(0.54 - blur * 0.35, 0.82, rz);
  const overDarkBand = overStrip * (1 - overBaffle) * sharp * (0.72 + 0.16 * ultraSharp);
  const overPulse = overStrip * (0.28 + 0.72 * overBaffle) * (0.65 + 1.05 * sharp + 0.45 * ultraSharp);

  // Lower-hemisphere studio cyclorama horizon reflection strip so flat vertical mirror-chrome box faces
  // (whose reflected vector tilts slightly downward under an elevated iso camera) reflect a crisp
  // bright-silver-to-dark-charcoal metallic mirror gradient rather than uniform flat matte gray!
  const lowerHorizonCoord = rz + 0.36 + (rx * 0.34 - ry * 0.28);
  const lowerRibbon = smoothstep(-0.12 - blur * 0.30, 0.04 + blur * 0.20, lowerHorizonCoord)
    * (1 - smoothstep(0.06 - blur * 0.16, 0.24 + blur * 0.28, lowerHorizonCoord));
  const lowerDarkBelt = (1 - smoothstep(0.0, 0.26 + blur * 0.30, Math.abs(rz + 0.44 + rx * 0.20))) * ultraSharp;
  const lowerChromeGlow = lowerRibbon * (1.75 * ultraSharp);

  // Diagonal studio baffle across upper/mid reflections for ultra-smooth mirror chrome (roughness <= 0.12)
  // so flat chrome box panels show unmistakable high-contrast dark-slate to bright-white studio sweeps.
  const mirrorBandArg = rx * 3.8 - ry * 3.2 + rz * 4.8;
  const mirrorStripe = smoothstep(0.28, 0.88, Math.sin(mirrorBandArg));
  const mirrorDarkCut = (1 - smoothstep(-0.45, 0.32, Math.sin(mirrorBandArg + 1.4))) * ultraSharp;

  // Key softbox card at (-0.48, -0.62, 0.62)
  const kDot = rx * -0.4789 + ry * -0.6186 + rz * 0.623;
  const keyCard = smoothstep(0.70 - blur * 0.40, 0.95, kDot) * (0.45 + 1.55 * sharp + 0.45 * ultraSharp);

  // Cool side fill softbox at (0.68, 0.25, 0.69)
  const fDot = rx * 0.6793 + ry * 0.2497 + rz * 0.6893;
  const fillCard = smoothstep(0.74 - blur * 0.40, 0.95, fDot) * (0.28 + 0.90 * sharp + 0.30 * ultraSharp);

  // Front-right studio reflector card at (0.58, -0.74, -0.34) for crisp reflections on vertical iso faces
  const frDot = rx * 0.58 + ry * -0.74 + rz * -0.34;
  const frontCard = smoothstep(0.74 - blur * 0.32, 0.94, frDot) * (1.55 * ultraSharp);

  // Azimuthal dark vertical studio flags (creates unmistakable crisp metallic chrome reflection bands on cylinders)
  const az = Math.atan2(ry, rx);
  const azMod = 0.5 + 0.5 * Math.cos(az * 2.0 + 0.7);
  const sideMask = 1 - smoothstep(0.55, 0.92, Math.abs(rz));
  const flagContrast = 1 - sideMask * sharp * (0.76 + 0.16 * ultraSharp) * (1 - azMod);

  // Bright vertical accent strip opposite key light for crisp chrome highlights
  const stripDot = rx * 0.34 + ry * -0.88 + rz * 0.32;
  const accentStrip = smoothstep(0.80 - blur * 0.38, 0.96, stripDot) * (0.35 + 1.15 * sharp + 0.35 * ultraSharp);

  const darkCut = (1 - 0.78 * lowerDarkBelt) * (1 - 0.72 * mirrorDarkCut);
  lum = lum * flagContrast * (1 - overDarkBand) * darkCut;
  const mirrorBoost = mirrorStripe * ultraSharp * 1.10;
  const overAtten = 1 - 0.48 * mirrorDarkCut;
  out.r = lum + mirrorBoost * 0.98 + overPulse * overAtten * 1.02 + keyCard * 1.06 + fillCard * 0.90 + accentStrip * 0.98 + lowerChromeGlow * 0.96 + frontCard * 1.00;
  out.g = lum + mirrorBoost * 1.00 + overPulse * overAtten * 1.00 + keyCard * 1.02 + fillCard * 0.97 + accentStrip * 1.00 + lowerChromeGlow * 0.99 + frontCard * 1.01;
  out.b = lum * (darkTheme ? 1.08 : 1.04) + mirrorBoost * 1.05 + overPulse * overAtten * 0.98 + keyCard * 0.96 + fillCard * 1.12 + accentStrip * 1.06 + lowerChromeGlow * 1.06 + frontCard * 1.05;
}

function fbm3(x: number, y: number, z: number): number {
  return (
    vnoise3(x, y, z) * 0.55 +
    vnoise3(x * 2.03 + 7.1, y * 2.03 + 13.7, z * 2.03 + 3.9) * 0.30 +
    vnoise3(x * 4.07 + 19.3, y * 4.07 + 5.3, z * 4.07 + 11.1) * 0.15
  );
}

/** Domain-warped 3D growth-ring wood grain + open-pore fiber along axis (matches GPU `woodGrainEval`). */
function evalWoodGrain(
  wx: number,
  wy: number,
  wz: number,
  gnX: number,
  gnY: number,
  gnZ: number,
  cfg: ResolvedCpuFinish,
  s: number,
): { ring: number; pore: number } {
  const qu = (wx * cfg.ux + wy * cfg.uy + wz * cfg.uz) / s;
  const qv = (wx * cfg.vx + wy * cfg.vy + wz * cfg.vz) / s;
  const qa = (wx * cfg.ax + wy * cfg.ay + wz * cfg.az) / s;
  const warp = fbm3(qu * 0.16, qv * 0.16, qa * 0.018);
  const radial = Math.hypot(qu * 0.34 + 3.1, qv * 0.34 - 2.2) + warp * 2.25;
  const ringWave = Math.sin(radial * 5.2);
  const ring = smoothstep(-0.56, 0.58, ringWave);
  const fineWarp = vnoise3(qu * 0.72, qv * 0.72, qa * 0.045) * 0.65;
  const fiber = vnoise3(qu * 2.4 + fineWarp, qv * 2.4, qa * 0.12);
  const pore = smoothstep(0.60, 0.88, fiber);
  const endBlend = smoothstep(0.75, 0.96, Math.abs(gnX * cfg.ax + gnY * cfg.ay + gnZ * cfg.az));
  const effRing = ring * (1 - endBlend) + (ring * 0.80 + fiber * 0.20) * endBlend;
  return { ring: clamp01(effRing), pore };
}

/**
 * Evaluates lightweight world-space procedural finish relief (normal, albedo multiplier, roughness, anisotropy)
 * into `out` without allocating per-pixel objects.
 */
export function evaluateProceduralFinish(
  cfg: ResolvedCpuFinish,
  wx: number,
  wy: number,
  wz: number,
  gnX: number,
  gnY: number,
  gnZ: number,
  wnX: number,
  wnY: number,
  wnZ: number,
  rough0: number,
  pixelWorldSize: number,
  out: FinishEvalOutput,
): void {
  const k = cfg.strength;
  out.nx = wnX;
  out.ny = wnY;
  out.nz = wnZ;
  out.albedoScale = 1;
  out.roughness = rough0;
  out.aniso = 0;
  out.alongX = 1;
  out.alongY = 0;
  out.alongZ = 0;

  if (cfg.kind === 'straight_knurl') {
    const nu = wnX * cfg.ux + wnY * cfg.uy + wnZ * cfg.uz;
    const nv = wnX * cfg.vx + wnY * cfg.vy + wnZ * cfg.vz;
    const nRad = Math.hypot(nu, nv);
    const dotA = Math.abs(wnX * cfg.ax + wnY * cfg.ay + wnZ * cfg.az);
    const sideMask = 1 - smoothstep(0.55, 0.85, dotA);
    if (nRad < 1e-4 || sideMask <= 1e-4) return;
    const theta = Math.atan2(nv, nu);
    const ribCount = Math.floor(Math.min(128, Math.max(16, 48 / Math.max(cfg.scale, 0.2))) + 0.5);
    const ang = ribCount * theta;
    const wave = 0.5 + 0.5 * Math.cos(ang);
    const h = Math.pow(clamp01(wave), 0.78);
    const slope = -Math.sin(ang) * 0.55;
    const eff = k * sideMask;

    // Tangent = cross(axis, wn)
    const tx = cfg.ay * wnZ - cfg.az * wnY;
    const ty = cfg.az * wnX - cfg.ax * wnZ;
    const tz = cfg.ax * wnY - cfg.ay * wnX;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-6) {
      const invT = (-0.92 * eff * slope) / tLen;
      writePerturbedNormal(wnX, wnY, wnZ, tx * invT, ty * invT, tz * invT, out);
    }
    out.albedoScale = 1 + (0.74 + 0.40 * h - 1) * eff;
    out.roughness = Math.min(1, Math.max(0.02, rough0 + (0.14 - 0.18 * h) * eff));
    return;
  }

  if (cfg.kind === 'turned') {
    const relX = wx - cfg.ox;
    const relY = wy - cfg.oy;
    const relZ = wz - cfg.oz;
    const along = relX * cfg.ax + relY * cfg.ay + relZ * cfg.az;
    const radX = relX - along * cfg.ax;
    const radY = relY - along * cfg.ay;
    const radZ = relZ - along * cfg.az;
    const rDist = Math.hypot(radX, radY, radZ);
    const effS = Math.max(cfg.scale, pixelWorldSize * 1.25);
    const phase = 6.2831853 * (rDist / effS + along / (effS * 1.4));
    const groove = 0.5 + 0.5 * Math.cos(phase);
    const fineGroove = 0.5 + 0.5 * Math.cos(phase * 2.3 + 1.1);
    const h0 = groove * 0.68 + fineGroove * 0.32;
    const slope = -Math.sin(phase) * 0.65 - Math.sin(phase * 2.3 + 1.1) * 0.30;

    if (rDist > 1e-4) {
      const invR = 1 / rDist;
      const rdx = radX * invR;
      const rdy = radY * invR;
      const rdz = radZ * invR;
      // Project radial slope perpendicular to wn for concentric lathe groove normal relief.
      const rDotN = rdx * wnX + rdy * wnY + rdz * wnZ;
      const gx = rdx - rDotN * wnX;
      const gy = rdy - rDotN * wnY;
      const gz = rdz - rDotN * wnZ;
      const gLen = Math.hypot(gx, gy, gz);
      if (gLen > 1e-5) {
        const bf = (-0.26 * k * slope) / gLen;
        writePerturbedNormal(wnX, wnY, wnZ, gx * bf, gy * bf, gz * bf, out);
      }
      // Circumferential groove tangent T = cross(axis, rad) projected perpendicular to wn -> 4-quadrant butterfly sheen!
      const rawTx = cfg.ay * rdz - cfg.az * rdy;
      const rawTy = cfg.az * rdx - cfg.ax * rdz;
      const rawTz = cfg.ax * rdy - cfg.ay * rdx;
      const tDotN = rawTx * out.nx + rawTy * out.ny + rawTz * out.nz;
      const tx = rawTx - tDotN * out.nx;
      const ty = rawTy - tDotN * out.ny;
      const tz = rawTz - tDotN * out.nz;
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 1e-5) {
        const centerFade = smoothstep(0, effS * 0.45, rDist);
        out.alongX = tx / tLen;
        out.alongY = ty / tLen;
        out.alongZ = tz / tLen;
        out.aniso = 0.86 * k * centerFade;
      }
    }
    out.albedoScale = 1 + (0.84 + 0.28 * h0 - 1) * k;
    out.roughness = Math.min(1, Math.max(0.03, rough0 + (0.04 - 0.08 * h0) * k));
    return;
  }

  if (cfg.kind === 'wood_grain') {
    const s = Math.max(cfg.scale, pixelWorldSize * 0.9);
    const wd = evalWoodGrain(wx, wy, wz, gnX, gnY, gnZ, cfg, s);
    const e = s * 0.35;
    const h0 = wd.ring - wd.pore * 0.35;
    const wdu = evalWoodGrain(wx + cfg.ux * e, wy + cfg.uy * e, wz + cfg.uz * e, gnX, gnY, gnZ, cfg, s);
    const wdv = evalWoodGrain(wx + cfg.vx * e, wy + cfg.vy * e, wz + cfg.vz * e, gnX, gnY, gnZ, cfg, s);
    const du = (wdu.ring - wdu.pore * 0.35 - h0);
    const dv = (wdv.ring - wdv.pore * 0.35 - h0);
    const gx = cfg.ux * du + cfg.vx * dv;
    const gy = cfg.uy * du + cfg.vy * dv;
    const gz = cfg.uz * du + cfg.vz * dv;
    const gDotN = gx * wnX + gy * wnY + gz * wnZ;
    const bf = -0.18 * k;
    writePerturbedNormal(wnX, wnY, wnZ, (gx - gDotN * wnX) * bf, (gy - gDotN * wnY) * bf, (gz - gDotN * wnZ) * bf, out);
    // Rich oiled earlywood-to-latewood contrast so dark woods (e.g. walnut_oiled #381606) show distinct warm grain bands.
    const woodAlb = (0.30 + 1.68 * Math.pow(wd.ring, 0.86)) * (1 - wd.pore * 0.48);
    out.albedoScale = 1 + (woodAlb - 1) * k;
    out.roughness = Math.min(1, Math.max(0.04, rough0 + (0.18 - 0.26 * wd.ring + wd.pore * 0.20) * k));
    return;
  }

  // Softly prevent sub-pixel finishes from disappearing completely at contact-sheet scale.
  const s = cfg.kind === 'bead_blasted' || cfg.kind === 'leather_grain' || cfg.kind === 'brushed_metal'
    ? Math.max(cfg.scale, pixelWorldSize * 1.45)
    : cfg.scale;
  const qx = wx / s;
  const qy = wy / s;
  const qz = wz / s;
  const plane = dominantPlaneFrame(gnX, gnY, gnZ);
  const pu = plane === 0 ? qy : qx;
  const pv = plane === 2 ? qy : qz;

  const addPlaneBump = (du: number, dv: number, scaleBump: number): void => {
    const f = -scaleBump * k;
    if (plane === 0) writePerturbedNormal(wnX, wnY, wnZ, 0, du * f, dv * f, out);
    else if (plane === 1) writePerturbedNormal(wnX, wnY, wnZ, du * f, 0, dv * f, out);
    else writePerturbedNormal(wnX, wnY, wnZ, du * f, dv * f, 0, out);
  };

  switch (cfg.kind) {
    case 'knurled': {
      const e = 0.08;
      const h0 = knurlHeight2D(pu, pv);
      const du = (knurlHeight2D(pu + e, pv) - h0) / e;
      const dv = (knurlHeight2D(pu, pv + e) - h0) / e;
      addPlaneBump(du, dv, 0.48);
      out.albedoScale = 1 + (0.78 + 0.34 * h0 - 1) * k;
      out.roughness = Math.min(1, Math.max(0.02, rough0 + (0.04 + (1 - h0) * 0.14) * k));
      return;
    }
    case 'brushed_metal': {
      let h0: number;
      if (cfg.hasExplicitAxis) {
        const along = wx * cfg.ax + wy * cfg.ay + wz * cfg.az;
        const cu = wx * cfg.ux + wy * cfg.uy + wz * cfg.uz;
        const cv = wx * cfg.vx + wy * cfg.vy + wz * cfg.vz;
        const sa = s;
        const g1 = vnoise3((along / sa) * 0.06, (cu / sa) * 2.6, (cv / sa) * 2.6 + 1.7);
        const g2 = vnoise3((along / sa) * 0.03, (cu / sa) * 6.0, (cv / sa) * 6.0 + 4.9);
        h0 = g1 * 0.6 + g2 * 0.4;
        const du = (vnoise3((along / sa) * 0.06, ((cu + 0.22 * sa) / sa) * 2.6, (cv / sa) * 2.6 + 1.7) - g1) * 0.9;
        const dv = (vnoise3((along / sa) * 0.06, (cu / sa) * 2.6, ((cv + 0.22 * sa) / sa) * 2.6 + 1.7) - g1) * 0.9;
        const gx = cfg.ux * du + cfg.vx * dv;
        const gy = cfg.uy * du + cfg.vy * dv;
        const gz = cfg.uz * du + cfg.vz * dv;
        const gDotN = gx * wnX + gy * wnY + gz * wnZ;
        const bf = -0.36 * k;
        writePerturbedNormal(wnX, wnY, wnZ, (gx - gDotN * wnX) * bf, (gy - gDotN * wnY) * bf, (gz - gDotN * wnZ) * bf, out);
        // Set anisotropic brush tangent along finish axis projected onto tangent plane.
        const aDotN = cfg.ax * out.nx + cfg.ay * out.ny + cfg.az * out.nz;
        const tx = cfg.ax - aDotN * out.nx;
        const ty = cfg.ay - aDotN * out.ny;
        const tz = cfg.az - aDotN * out.nz;
        const tLen = Math.hypot(tx, ty, tz);
        if (tLen > 1e-4) {
          out.alongX = tx / tLen;
          out.alongY = ty / tLen;
          out.alongZ = tz / tLen;
          out.aniso = 0.56 * k;
        }
      } else {
        const g1 = vnoise3(pu * 0.055, pv * 3.0, 1.3 + plane * 2.1);
        const g2 = vnoise3(pu * 0.03, pv * 6.8, 4.7 + plane * 1.9);
        h0 = g1 * 0.6 + g2 * 0.4;
        const dv = (vnoise3(pu * 0.055, (pv + 0.12) * 3.0, 1.3 + plane * 2.1) - g1) / 0.12;
        addPlaneBump(0, dv, 0.22);
      }
      out.albedoScale = 1 + (0.87 + 0.24 * h0 - 1) * k;
      out.roughness = Math.min(1, Math.max(0.02, rough0 + (-0.05 + 0.18 * (1 - h0)) * k));
      return;
    }
    case 'leather_grain': {
      const e = 0.14;
      const c0 = leatherHeight2D(pu, pv);
      const du = (leatherHeight2D(pu + e, pv).h - c0.h) / e;
      const dv = (leatherHeight2D(pu, pv + e).h - c0.h) / e;
      addPlaneBump(du, dv, 0.34);
      const shade = 0.90 + 0.15 * clamp01(c0.h * 0.6 + c0.crevice * 0.4);
      out.albedoScale = 1 + (shade - 1) * k;
      out.roughness = Math.min(1, Math.max(0.08, rough0 + (0.12 - 0.14 * c0.h) * k));
      return;
    }
    case 'bead_blasted': {
      const g1 = vnoise3(qx, qy, qz);
      const g2 = vnoise3(qx * 2.13 + 7.3, qy * 2.13 + 13.1, qz * 2.13 + 4.7);
      const h0 = g1 * 0.6 + g2 * 0.4;
      const e = 0.25;
      const gx = (vnoise3(qx + e, qy, qz) - g1) / e;
      const gy = (vnoise3(qx, qy + e, qz) - g1) / e;
      const gz = (vnoise3(qx, qy, qz + e) - g1) / e;
      const dotG = gx * wnX + gy * wnY + gz * wnZ;
      const bf = -0.18 * k;
      writePerturbedNormal(wnX, wnY, wnZ, (gx - dotG * wnX) * bf, (gy - dotG * wnY) * bf, (gz - dotG * wnZ) * bf, out);
      out.albedoScale = 1 + (0.935 + 0.13 * h0 - 1) * k;
      out.roughness = Math.min(1, Math.max(0.08, rough0 + (0.04 + (0.5 - h0) * 0.08) * k));
      return;
    }
    case 'carbon_weave': {
      const e = 0.12;
      const c0 = twillHeight2D(pu, pv);
      const du = (twillHeight2D(pu + e, pv).h - c0.h) / e;
      const dv = (twillHeight2D(pu, pv + e).h - c0.h) / e;
      addPlaneBump(du, dv, 0.34);
      out.albedoScale = 1 + (c0.albedo - 1) * k;
      out.roughness = Math.min(1, Math.max(0.08, rough0 + (0.07 - 0.11 * c0.h) * k));
      return;
    }
    case 'cast_grain': {
      const g1 = vnoise3(qx * 1.3, qy * 1.3, qz * 1.3 + 2.1);
      const g2 = vnoise3(qx * 2.9 + 5.7, qy * 2.9 + 11.4, qz * 2.9 + 8.3);
      const g3 = vnoise3(qx * 5.8 + 13.2, qy * 5.8 + 3.9, qz * 5.8 + 17.5);
      const h0 = g1 * 0.48 + g2 * 0.32 + g3 * 0.2;
      const e = 0.2;
      const gx = (vnoise3((qx + e) * 1.3, qy * 1.3, qz * 1.3 + 2.1) - g1) / e;
      const gy = (vnoise3(qx * 1.3, (qy + e) * 1.3, qz * 1.3 + 2.1) - g1) / e;
      const gz = (vnoise3(qx * 1.3, qy * 1.3, (qz + e) * 1.3 + 2.1) - g1) / e;
      const dotG = gx * wnX + gy * wnY + gz * wnZ;
      const bf = -0.45 * k;
      writePerturbedNormal(wnX, wnY, wnZ, (gx - dotG * wnX) * bf, (gy - dotG * wnY) * bf, (gz - dotG * wnZ) * bf, out);
      out.albedoScale = 1 + (0.86 + 0.24 * h0 - 1) * k;
      out.roughness = Math.min(1, Math.max(0.08, rough0 + (0.10 + (0.5 - h0) * 0.14) * k));
      return;
    }
    case 'wire_mesh': {
      const e = 0.08;
      const m0 = wireMesh2D(pu, pv);
      const du = (wireMesh2D(pu + e, pv).h - m0.h) / e;
      const dv = (wireMesh2D(pu, pv + e).h - m0.h) / e;
      addPlaneBump(du, dv, 0.42);
      out.albedoScale = 1 + (m0.albedo - 1) * k;
      out.roughness = Math.min(1, Math.max(0.08, rough0 + (0.28 - 0.30 * m0.h) * k));
      return;
    }
  }
}
