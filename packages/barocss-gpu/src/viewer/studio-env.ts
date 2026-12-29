// G15b: procedural studio environments, made in our own code (no image downloads) as equirectangular RGBA bytes (sRGB,
// Z up: the top row overhead, the middle column looking along +X) for Viewer.createTexture and Environment.map. A photo
// studio's light on a part: softboxes in a dark room, or a white cyclorama with a light bank over it.

/** The studios: `softbox` — a dark room, a large key overhead in front, a fill to the side and a strip behind;
 *  `cyclorama` — a seamless white backdrop curving into the floor, a light bank above;
 *  `studio-warm` — a warm-neutral `#f4f3ef` industrial-design softbox studio with sculpted negative fill. */
export type StudioEnvironment = 'softbox' | 'cyclorama' | 'studio-warm';
export const STUDIO_ENVIRONMENTS: readonly StudioEnvironment[] = ['softbox', 'cyclorama', 'studio-warm'];

/** A softbox on the sphere: its centre (azimuth from +X toward +Y, elevation above the horizon; degrees), its half size
 *  (degrees) and its brightness (linear). */
interface Panel { azimuth: number; elevation: number; halfWidth: number; halfHeight: number; brightness: number; tint?: readonly [number, number, number] }
interface Flag { azimuth: number; elevation: number; halfWidth: number; halfHeight: number; floor: number; feather?: number }
interface Studio { panels: readonly Panel[]; flags?: readonly Flag[]; sky: (elevation: number) => number; floor: (elevation: number) => number; tint: readonly [number, number, number] }

const STUDIOS: Record<StudioEnvironment, Studio> = {
  softbox: {
    // (The part's front faces −Y, as the studio's views look: the key is up and in front of it, left; the fill right.)
    panels: [
      { azimuth: -120, elevation: 50, halfWidth: 28, halfHeight: 16, brightness: 1 },
      { azimuth: -30, elevation: 20, halfWidth: 12, halfHeight: 22, brightness: 0.45 },
      { azimuth: 90, elevation: 30, halfWidth: 40, halfHeight: 4, brightness: 0.8 },
    ],
    sky: e => 0.035 + 0.03 * Math.max(0, e) / 90,
    floor: () => 0.025,
    tint: [1, 1, 1],
  },
  cyclorama: {
    panels: [{ azimuth: -90, elevation: 75, halfWidth: 60, halfHeight: 12, brightness: 1 }],
    sky: e => 0.62 + 0.18 * Math.max(0, e) / 90,
    // (The floor brightest where it meets the backdrop, darker straight down: the cove's soft horizon.)
    floor: e => 0.32 + 0.3 * Math.exp(e / 12),
    tint: [1, 0.985, 0.96],
  },
  'studio-warm': {
    // High-contrast studio strips against dark negative-fill walls (~0.02–0.05 base;
    // paired with mapIntensity ~2.8 in path-tracing so strips hit HDR radiance and walls sit ~0.04–0.14).
    panels: [
      { azimuth: -120, elevation: 52, halfWidth: 28, halfHeight: 18, brightness: 1.0 },
      { azimuth: 20, elevation: 60, halfWidth: 72, halfHeight: 15, brightness: 1.0 },
      { azimuth: 12, elevation: 34, halfWidth: 16, halfHeight: 26, brightness: 0.96 },
      { azimuth: 126, elevation: 30, halfWidth: 18, halfHeight: 30, brightness: 0.95 },
      { azimuth: 74, elevation: 22, halfWidth: 14, halfHeight: 20, brightness: 0.54 },
    ],
    sky: e => 0.028 + 0.045 * Math.max(0, e) / 90,
    floor: e => 0.020 + 0.014 * Math.exp(e / 20),
    tint: [1, 0.988, 0.965],
  },
};

const encode = (x: number) => Math.round(255 * Math.min(1, Math.max(0, x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)));
const soft = (d: number, edge: number) => { const t = Math.min(1, Math.max(0, d / edge)); return 1 - t * t * (3 - 2 * t); };
/** The angle between two azimuths (degrees, −180 – 180). */
const turn = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

export interface StudioHdrEnvironment {
  readonly width: number;
  readonly height: number;
  /** Linear RGBA float32 equirectangular radiance (`width * height * 4`, unclamped HDR). */
  readonly data: Float32Array;
}

const STUDIOS_HDR: Record<StudioEnvironment, Studio> = {
  softbox: {
    panels: [
      { azimuth: -120, elevation: 50, halfWidth: 24, halfHeight: 14, brightness: 9.0 },
      { azimuth: -30, elevation: 20, halfWidth: 10, halfHeight: 20, brightness: 3.6 },
      { azimuth: 90, elevation: 30, halfWidth: 36, halfHeight: 4, brightness: 7.5 },
    ],
    sky: e => 0.02 + 0.025 * Math.max(0, e) / 90,
    floor: () => 0.015,
    tint: [1, 1, 1],
  },
  cyclorama: {
    panels: [{ azimuth: -90, elevation: 72, halfWidth: 56, halfHeight: 12, brightness: 6.0 }],
    sky: e => 0.55 + 0.20 * Math.max(0, e) / 90,
    floor: e => 0.28 + 0.26 * Math.exp(e / 12),
    tint: [1, 0.985, 0.96],
  },
  'studio-warm': {
    // True HDR commercial tabletop studio dome:
    // - Carves a deep negative-fill valley across az=112..148 deg, el=22..48 deg flanked by sharp rim strips
    //   at az=88 deg & az=162 deg so high-elevation tabletop views (el=30..42 deg) keep dark keys & OLED glass
    //   deep while +Z diamond-turned brass caps carve a crisp 4-quadrant radial butterfly sheen (#6021).
    // - Keeps -Y vertical flat glass mirror cones (az=-135/-90/-45, el=-19..-27) in deep negative fill to prevent
    //   milky glare veils (#6116), while flanking vertical accents above/below energize -Y turned brass 4-quadrant
    //   butterfly lobes and an off-zenith overhead (+135,+58) fill preserves +Z >= -Y aluminum parity (#6117)
    //   without polluting low-elevation +Z OLED glass reflections (az=135, el=12..42) or zenith (#6145).
    panels: [
      { azimuth: -120, elevation: 50, halfWidth: 18, halfHeight: 12, brightness: 6.8 },
      { azimuth: 20, elevation: 62, halfWidth: 18, halfHeight: 8.0, brightness: 5.8 },
      { azimuth: 14, elevation: 38, halfWidth: 10, halfHeight: 12, brightness: 4.2 },
      { azimuth: 62, elevation: 24, halfWidth: 10, halfHeight: 11, brightness: 2.35, tint: [1.04, 0.99, 0.92] },
      { azimuth: 98, elevation: 28, halfWidth: 9.0, halfHeight: 17, brightness: 7.6, tint: [1.03, 0.99, 0.93] },
      { azimuth: 166, elevation: 30, halfWidth: 9.0, halfHeight: 17, brightness: 7.8, tint: [1.03, 0.99, 0.93] },
      { azimuth: 135, elevation: 58, halfWidth: 18, halfHeight: 8.5, brightness: 4.7, tint: [1.02, 0.99, 0.95] },
      { azimuth: 112, elevation: -16, halfWidth: 13, halfHeight: 13, brightness: 2.0, tint: [1.04, 0.99, 0.92] },
      { azimuth: 164, elevation: -36, halfWidth: 14, halfHeight: 11, brightness: 7.2, tint: [1.04, 0.99, 0.92] },
      { azimuth: -20, elevation: -16, halfWidth: 10, halfHeight: 12, brightness: 1.12, tint: [1.02, 0.99, 0.94] },
      { azimuth: -74, elevation: -36, halfWidth: 5.5, halfHeight: 5.5, brightness: 6.4, tint: [1.04, 0.99, 0.92] },
      { azimuth: -45, elevation: 16, halfWidth: 5.0, halfHeight: 6.5, brightness: 8.4, tint: [1.04, 0.99, 0.92] },
      { azimuth: -45, elevation: -41, halfWidth: 5.5, halfHeight: 6.0, brightness: 8.2, tint: [1.04, 0.99, 0.92] },
      { azimuth: -135, elevation: 4, halfWidth: 5.5, halfHeight: 6.0, brightness: 8.0, tint: [1.04, 0.99, 0.92] },
      { azimuth: -135, elevation: -46, halfWidth: 5.5, halfHeight: 6.0, brightness: 7.6, tint: [1.04, 0.99, 0.92] },
      { azimuth: 82, elevation: -8, halfWidth: 6.5, halfHeight: 16, brightness: 4.6, tint: [1.03, 0.99, 0.94] },
      { azimuth: -96, elevation: -4, halfWidth: 5.5, halfHeight: 8.5, brightness: 4.6, tint: [1.03, 0.99, 0.94] },
      { azimuth: 4, elevation: -8, halfWidth: 6.0, halfHeight: 16, brightness: 4.4, tint: [1.03, 0.99, 0.94] },
    ],
    // Vertical black negative-fill scrim flags around the horizon carve crisp commercial dark bands on mirror chrome (#6098)
    // while keeping high-elevation tabletop views (#6021), butterfly accents, and deep floor bounce (#6016, el=-75) intact.
    flags: [
      { azimuth: -52, elevation: -15, halfWidth: 16, halfHeight: 11, floor: 0.018, feather: 4.5 },
      { azimuth: 42, elevation: -10, halfWidth: 23, halfHeight: 20, floor: 0.018, feather: 5.5 },
      { azimuth: 142, elevation: -8, halfWidth: 13, halfHeight: 16, floor: 0.018, feather: 5.0 },
      { azimuth: -158, elevation: -10, halfWidth: 16, halfHeight: 20, floor: 0.018, feather: 5.5 },
    ],
    sky: e => 0.022 + 0.036 * Math.max(0, e) / 90,
    floor: e => {
      const t = Math.min(1, Math.max(0, (-e - 28) / 26));
      const deep = t * t * (3 - 2 * t);
      return 0.028 + 0.305 * deep;
    },
    tint: [1, 0.988, 0.965],
  },
};

const F32_SCRATCH = new Float32Array(1);
const U32_SCRATCH = new Uint32Array(F32_SCRATCH.buffer);
/** IEEE-754 binary32 to binary16 conversion for universal `rgba16float` WebGPU texture upload. */
export function floatToHalf(value: number): number {
  F32_SCRATCH[0] = value;
  const x = U32_SCRATCH[0];
  const sign = (x >>> 16) & 0x8000;
  const rawExp = (x >>> 23) & 0xff;
  const mant = x & 0x007fffff;
  if (rawExp === 0xff) return sign | 0x7c00 | (mant ? 0x0200 : 0);
  const exp = rawExp - 127 + 15;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const sub = (mant | 0x00800000) >>> (1 - exp);
    return sign | ((sub + 0x00001000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  // Use `+` (not `|`) so mantissa rounding carry increments the exponent instead of wrapping down.
  const h = (exp << 10) + ((mant + 0x00001000) >>> 13);
  return sign | Math.min(h, 0x7bff);
}

/** Packs linear RGBA float32 pixels into IEEE-754 half-float `Uint16Array` for `rgba16float` upload. */
export function encodeRgba16Float(rgba: Float32Array): Uint16Array {
  const out = new Uint16Array(rgba.length);
  for (let i = 0; i < rgba.length; i++) out[i] = floatToHalf(rgba[i]);
  return out;
}

/** Generates an unclamped linear HDR equirectangular studio environment (`width * width/2` RGBA f32). */
export function studioEnvironmentHdr(kind: StudioEnvironment, width = 512, azimuthOffsetDeg = 0): StudioHdrEnvironment {
  const s = STUDIOS_HDR[kind], height = width / 2, data = new Float32Array(width * height * 4);
  const azOff = Number.isFinite(azimuthOffsetDeg) ? azimuthOffsetDeg : 0;
  for (let y = 0; y < height; y++) {
    const elevation = 90 - ((y + 0.5) / height) * 180;
    const base = elevation >= 0 ? s.sky(elevation) : s.floor(elevation);
    const cosEl = Math.cos((elevation * Math.PI) / 180);
    for (let x = 0; x < width; x++) {
      const azimuth = ((x + 0.5) / width) * 360 - 180;
      let vr = base * s.tint[0];
      let vg = base * s.tint[1];
      let vb = base * s.tint[2];
      for (const p of s.panels) {
        const dx = Math.abs(turn(azimuth - (p.azimuth + azOff))) * cosEl - p.halfWidth;
        const dy = Math.abs(elevation - p.elevation) - p.halfHeight;
        const k = soft(Math.max(dx, dy, 0), Math.min(p.halfWidth, p.halfHeight) * 0.48 + 2.0);
        if (k > 0) {
          const pt = p.tint ?? s.tint;
          vr = Math.max(vr, (p.brightness * k + base * (1 - k)) * pt[0]);
          vg = Math.max(vg, (p.brightness * k + base * (1 - k)) * pt[1]);
          vb = Math.max(vb, (p.brightness * k + base * (1 - k)) * pt[2]);
        }
      }
      if (s.flags) {
        for (const fl of s.flags) {
          const dx = Math.abs(turn(azimuth - (fl.azimuth + azOff))) * cosEl - fl.halfWidth;
          const dy = Math.abs(elevation - fl.elevation) - fl.halfHeight;
          const k = soft(Math.max(dx, dy, 0), fl.feather ?? 4.0);
          if (k > 0) {
            vr = vr * (1 - k) + fl.floor * s.tint[0] * k;
            vg = vg * (1 - k) + fl.floor * s.tint[1] * k;
            vb = vb * (1 - k) + fl.floor * s.tint[2] * k;
          }
        }
      }
      const i = (y * width + x) * 4;
      data[i] = vr;
      data[i + 1] = vg;
      data[i + 2] = vb;
      data[i + 3] = 1;
    }
  }
  return { width, height, data };
}

/** A studio environment's pixels: `width` × width/2, RGBA sRGB bytes, rows top (overhead) to bottom. */
export function studioEnvironment(kind: StudioEnvironment, width = 1024): { width: number; height: number; data: Uint8Array } {
  const s = STUDIOS[kind], height = width / 2, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    // (Row y's elevation: +90 overhead to −90 below; column x's azimuth as envUv reads it, −180 at the left edge.)
    const elevation = 90 - ((y + 0.5) / height) * 180;
    const base = elevation >= 0 ? s.sky(elevation) : s.floor(elevation);
    for (let x = 0; x < width; x++) {
      const azimuth = ((x + 0.5) / width) * 360 - 180;
      let v = base;
      for (const p of s.panels) {
        // (A panel's distance in its own axes, the azimuth's narrowed toward the pole; a soft edge a fifth of its size.)
        const dx = Math.abs(turn(azimuth - p.azimuth)) * Math.cos((elevation * Math.PI) / 180) - p.halfWidth;
        const dy = Math.abs(elevation - p.elevation) - p.halfHeight;
        const k = soft(Math.max(dx, dy, 0), Math.min(p.halfWidth, p.halfHeight) * 0.4 + 1);
        if (k > 0) v = Math.max(v, p.brightness * k + base * (1 - k));
      }
      const i = (y * width + x) * 4;
      data[i] = encode(v * s.tint[0]); data[i + 1] = encode(v * s.tint[1]); data[i + 2] = encode(v * s.tint[2]); data[i + 3] = 255;
    }
  }
  return { width, height, data };
}
