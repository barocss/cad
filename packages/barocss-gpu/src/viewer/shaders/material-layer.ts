// G15a material evaluation shared by the raster surface and the G15c path tracer.
// The caller provides PI, ggx, smith, schlick and its per-hit object (model and finish vectors).
export const materialLayerWGSL = /* wgsl */ `
struct Layer { n: vec3f, rough: f32, along: vec3f, aniso: f32, coatN: vec3f, coat: f32, coatRough: f32, film: f32, albedoScale: f32 }
fn plainLayer(n: vec3f, rough: f32) -> Layer { return Layer(n, rough, vec3f(0.0), 0.0, n, 0.0, 0.0, 0.0, 1.0); }
/** The mesh's linear part (rotation and a uniform scale) and the world point in its frame. */
fn meshAxes() -> mat3x3f { return mat3x3f(object.model[0].xyz, object.model[1].xyz, object.model[2].xyz); }
fn meshPoint(world: vec3f) -> vec3f {
  let r = meshAxes();
  return transpose(r) * (world - object.model[3].xyz) / max(dot(r[0], r[0]), 1e-30);
}
fn hash3(p: vec3i) -> f32 {
  let h = bitcast<vec3u>(p) * vec3u(1597334673u, 3812015801u, 2798796415u);
  let k = (h.x ^ h.y ^ h.z) * 1597334673u;
  return f32(k >> 8u) / 16777216.0;
}
/** Value noise, 0–1, smooth between the lattice's points. */
fn vnoise(q: vec3f) -> f32 {
  let i = vec3i(floor(q));
  let f = fract(q);
  let u = f * f * (3.0 - 2.0 * f);
  let x0 = mix(mix(hash3(i), hash3(i + vec3i(1, 0, 0)), u.x), mix(hash3(i + vec3i(0, 1, 0)), hash3(i + vec3i(1, 1, 0)), u.x), u.y);
  let x1 = mix(mix(hash3(i + vec3i(0, 0, 1)), hash3(i + vec3i(1, 0, 1)), u.x), mix(hash3(i + vec3i(0, 1, 1)), hash3(i + vec3i(1, 1, 1)), u.x), u.y);
  return mix(x0, x1, u.z);
}
/** How much of a detail f times finer than the marks a pixel can still show, fp the pixel's footprint in marks:
 *  details nearing two to a pixel fade out (so fine marks become roughness, never sparkle). */
fn band(f: f32, fp: f32) -> f32 { return 1.0 - smoothstep(0.3, 0.8, fp * f); }
fn fbm(q: vec3f, octaves: i32, fp: f32) -> f32 {
  var s = 0.0;
  var a = 0.5;
  var f = 1.0;
  var p = q;
  for (var i = 0; i < octaves; i++) { s += a * vnoise(p) * band(f, fp); p = p * 2.03 + vec3f(17.1, 3.7, 9.2); a *= 0.5; f *= 2.03; }
  return s;
}
/** A unit direction square to a (the knurl's and the brush's frame across the axis). */
fn crossAxis(a: vec3f) -> vec3f { return normalize(select(cross(a, vec3f(1.0, 0.0, 0.0)), cross(a, vec3f(0.0, 1.0, 0.0)), abs(a.x) > 0.7)); }
/** Triplanar blend weights from local surface normal (sharpened to prevent ghosting across corners). */
fn triplanarWeights(nl: vec3f) -> vec3f {
  let nl2 = nl * nl;
  let w = nl2 * nl2 * nl2;
  return w / max(w.x + w.y + w.z, 1e-6);
}
/** 2×2 twill woven carbon fiber cell sampled on a 2D plane.
 *  Returns (height 0..1, albedo 0.72..1.18, warpWeight 0..1, edgeMask 0..1). */
fn twillPlane(uv: vec2f, fp: f32) -> vec4f {
  let cell = vec2i(floor(uv));
  let f = fract(uv);
  let parity = (cell.x + cell.y) & 3;
  let isWarp = select(0.0, 1.0, parity < 2);
  let alongCoord = select(f.y, f.x, parity < 2);
  let acrossCoord = select(f.x, f.y, parity < 2);
  let arch = sin(PI * clamp(acrossCoord, 0.0, 1.0));
  let swell = 0.62 + 0.38 * sin(PI * clamp(alongCoord, 0.0, 1.0));
  let strand = 0.5 + 0.5 * sin(6.2831853 * acrossCoord * 5.0);
  let seamX = smoothstep(0.0, 0.10, min(f.x, 1.0 - f.x));
  let seamY = smoothstep(0.0, 0.10, min(f.y, 1.0 - f.y));
  let edge = seamX * seamY;
  let fineFade = band(3.0, fp);
  let h = (0.20 + 0.80 * arch * swell + (strand - 0.5) * 0.09 * fineFade) * (0.62 + 0.38 * edge);
  // Crisp warp/weft tonal flip produces unmistakable motorsport 2x2 twill under clearcoat.
  let towShade = mix(0.75, 1.15, isWarp) * (0.88 + 0.18 * swell) * (0.88 + 0.12 * edge) + (strand - 0.5) * 0.07 * fineFade;
  return vec4f(clamp(h, 0.0, 1.0), clamp(towShade, 0.72, 1.18), isWarp, edge);
}
/** Triplanar 2x2 twill carbon fiber sampling (seamless on spheres, curved panels, and flat faces). */
fn triplanarCarbon(p: vec3f, nl: vec3f, s: f32, fp: f32) -> vec4f {
  let q = p / s;
  let w = triplanarWeights(nl);
  let cx = twillPlane(q.yz, fp);
  let cy = twillPlane(q.xz, fp);
  let cz = twillPlane(q.xy, fp);
  return cx * w.x + cy * w.y + cz * w.z;
}
/** Triplanar directional brushed-metal micro-grooves aligned around finish axis a (Nyquist-filtered silky satin CNC hairlines). */
fn triplanarBrushed(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32) -> f32 {
  let u = crossAxis(a);
  let v = cross(a, u);
  let q = vec3f(dot(p, u), dot(p, v), dot(p, a)) / s;
  let w = triplanarWeights(vec3f(dot(nl, u), dot(nl, v), dot(nl, a)));
  let b1 = band(3.0, fp);
  let b2 = band(6.5, fp);
  let base = 0.5;
  let gx = mix(base, vnoise(vec3f(q.y * 0.065, q.z * 3.6, 1.3)), b1) * 0.58 + mix(base, vnoise(vec3f(q.y * 0.04, q.z * 7.5, 4.7)), b2) * 0.42;
  let gy = mix(base, vnoise(vec3f(q.x * 0.065, q.z * 3.6, 8.1)), b1) * 0.58 + mix(base, vnoise(vec3f(q.x * 0.04, q.z * 7.5, 2.9)), b2) * 0.42;
  let gz = mix(base, vnoise(vec3f(q.x * 0.065, q.y * 3.6, 5.5)), b1) * 0.58 + mix(base, vnoise(vec3f(q.x * 0.04, q.y * 7.5, 7.2)), b2) * 0.42;
  return gx * w.x + gy * w.y + gz * w.z;
}
/** Triplanar high-frequency isotropic sand-cast grain. */
fn triplanarCastGrain(p: vec3f, nl: vec3f, s: f32, fp: f32) -> f32 {
  let q = p / s;
  let w = triplanarWeights(nl);
  let g1 = vnoise(vec3f(q.yz * 1.4, 2.1)) * w.x + vnoise(vec3f(q.xz * 1.4, 6.3)) * w.y + vnoise(vec3f(q.xy * 1.4, 9.7)) * w.z;
  let g2 = vnoise(vec3f(q.yz * 3.0, 11.4)) * w.x + vnoise(vec3f(q.xz * 3.0, 15.2)) * w.y + vnoise(vec3f(q.xy * 3.0, 19.8)) * w.z;
  let g3 = vnoise(q * 6.0);
  return g1 * 0.48 * band(0.9, fp) + g2 * 0.32 * band(2.0, fp) + g3 * 0.20 * band(3.8, fp);
}
/** Triplanar ±45° diamond knurl heightfield (seamless across spheres, cylinders, collars, and flat grips). */
fn knurlPlane(uv: vec2f) -> f32 {
  let d1 = abs(fract(uv.x + uv.y) - 0.5) * 2.0;
  let d2 = abs(fract(uv.x - uv.y) - 0.5) * 2.0;
  return min(d1, d2);
}
fn triplanarKnurl(p: vec3f, nl: vec3f, s: f32, fp: f32) -> f32 {
  let q = p / s;
  let w = triplanarWeights(nl);
  let d = knurlPlane(q.yz) * w.x + knurlPlane(q.xz) * w.y + knurlPlane(q.xy) * w.z;
  return mix(0.5, d, band(1.0, fp));
}
fn hash2v(p: vec2i) -> vec2f {
  let h = bitcast<vec2u>(p) * vec2u(1597334673u, 3812015801u);
  let kx = (h.x ^ h.y) * 2798796415u;
  let ky = ((h.x * 3812015801u) ^ (h.y * 1597334673u)) * 1597334673u;
  return vec2f(f32(kx >> 8u), f32(ky >> 8u)) / 16777216.0;
}
/** 2D Voronoi pebbled leatherette plane: returns (height 0..1, creviceMask 0..1). */
fn leatherPlane(uv: vec2f, fp: f32) -> vec2f {
  let cell = vec2i(floor(uv));
  let f = fract(uv);
  var d1 = 8.0;
  var d2 = 8.0;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let o = vec2i(dx, dy);
      let pt = vec2f(o) + (0.15 + 0.70 * hash2v(cell + o));
      let r = pt - f;
      let d = dot(r, r);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  let r1 = sqrt(max(d1, 0.0));
  let r2 = sqrt(max(d2, 0.0));
  let crevice = smoothstep(0.0, 0.30, r2 - r1);
  let dome = sqrt(clamp(1.0 - r1 * r1 * 1.65, 0.0, 1.0));
  let micro = 1.0 + (vnoise(vec3f(uv * 5.2, 3.7)) - 0.5) * 0.10 * band(4.0, fp);
  let coarse = vnoise(vec3f(uv * 0.45 + vec2f(11.3, 4.7), 2.1));
  let hFine = clamp(dome * (0.42 + 0.58 * crevice) * micro, 0.0, 1.0);
  let bf = band(1.0, fp);
  let bfCoarse = band(0.45, fp);
  // Blend primary pebbles with coarser organic hide grain so fine scales stay tactile in PT without RT moire (#6017).
  let hCoarse = mix(0.56, 0.40 + 0.36 * coarse, bfCoarse);
  let cCoarse = mix(0.72, 0.52 + 0.40 * coarse, bfCoarse);
  return vec2f(mix(hCoarse, hFine, bf), mix(cCoarse, crevice, bf));
}
/** Seamless triplanar pebbled leatherette grain (zero pole NaNs, zero UV seams). */
fn triplanarLeather(p: vec3f, nl: vec3f, s: f32, fp: f32) -> vec2f {
  let q = p / s;
  let w = triplanarWeights(nl);
  var acc = vec2f(0.0);
  var ws = 0.0;
  if (w.x > 1e-3) { acc += leatherPlane(q.yz, fp) * w.x; ws += w.x; }
  if (w.y > 1e-3) { acc += leatherPlane(q.xz, fp) * w.y; ws += w.y; }
  if (w.z > 1e-3) { acc += leatherPlane(q.xy, fp) * w.z; ws += w.z; }
  return acc / max(ws, 1e-6);
}
/** Ultra-fine isotropic bead-blasted anodized aluminum micro-surface (zero directional banding or orange-peel). */
fn triplanarBeadBlasted(p: vec3f, s: f32, fp: f32) -> f32 {
  let q = (p * 4.8) / s;
  let g1 = vnoise(q + vec3f(1.3, 4.1, 2.7));
  let g2 = vnoise(q * 2.13 + vec3f(7.3, 13.1, 4.7));
  let g3 = vnoise(q * 4.37 + vec3f(2.9, 5.5, 19.3));
  let b1 = band(4.2, fp);
  let b2 = band(8.8, fp);
  let b3 = band(16.0, fp);
  return mix(0.5, g1, b1) * 0.30 + mix(0.5, g2, b2) * 0.40 + mix(0.5, g3, b3) * 0.30;
}
/** Radius-aware seam-free straight axial flutes/ribs around finish axis \`a\` (zero pole NaNs, #6030).
 *  Computes integer ribCount from physical circumference 2*PI*R and pitch s so small scroll wheels and large
 *  lens barrels share consistent physical pitch and band-limited anti-aliasing across RT and PT.
 *  Returns (height 0..1, analytic d(height)/d(theta) slope, sideMask 0..1, ribFade 0..1). */
fn straightKnurlEval(local: vec3f, nl: vec3f, a: vec3f, o: vec3f, s: f32, footprint: f32) -> vec4f {
  let u = crossAxis(a);
  let v = cross(a, u);
  let nu = dot(nl, u);
  let nv = dot(nl, v);
  let nRad = length(vec2f(nu, nv));
  let sideMask = 1.0 - smoothstep(0.55, 0.85, abs(dot(nl, a)));
  if (nRad < 1e-4 || sideMask <= 1e-4) { return vec4f(0.5, 0.0, 0.0, 0.0); }
  let rel = local - o;
  let radVec = rel - dot(rel, a) * a;
  let R = length(radVec);
  let circ = 6.2831853 * R;
  // Exact integer rib count prevents any seam jump at theta = ±PI while preserving physical pitch across radii.
  let rawRibs = select(64.0 / max(s, 0.2), circ / max(s * 2.5, 0.2), R > 1e-3);
  let ribCount = floor(clamp(rawRibs, 16.0, 240.0) + 0.5);
  let actualPitch = select(max(s * 2.5, 0.2), circ / ribCount, R > 1e-3);
  let ribFade = band(1.0, (footprint * 0.55) / max(actualPitch, 1e-4));
  let theta = atan2(nv, nu);
  let ang = ribCount * theta;
  let wave = 0.5 + 0.5 * cos(ang);
  let h = pow(clamp(wave, 0.0, 1.0), 0.68);
  let slope = -sin(ang) * 0.72;
  return vec4f(h, slope, sideMask, ribFade);
}
/** 2D orthogonal plain-weave metallic wire grill cell: returns (height 0..1, wireMask 0..1). */
fn wireMeshPlane(uv: vec2f, fp: f32) -> vec2f {
  let cell = vec2i(floor(uv));
  let f = fract(uv);
  let hw = 0.25;
  let parity = ((cell.x + cell.y) & 1) == 0;
  let dH = abs(f.y - 0.5);
  let dV = abs(f.x - 0.5);
  let uH = clamp(dH / hw, 0.0, 1.0);
  let uV = clamp(dV / hw, 0.0, 1.0);
  let profH = sqrt(max(1.0 - uH * uH, 0.0));
  let profV = sqrt(max(1.0 - uV * uV, 0.0));
  let maskH = 1.0 - smoothstep(hw - 0.045, hw + 0.025, dH);
  let maskV = 1.0 - smoothstep(hw - 0.045, hw + 0.025, dV);
  let archH = 0.40 + 0.60 * (0.5 + 0.5 * cos(6.2831853 * (f.x - 0.5))) * select(0.55, 1.0, parity);
  let archV = 0.40 + 0.60 * (0.5 + 0.5 * cos(6.2831853 * (f.y - 0.5))) * select(1.0, 0.55, parity);
  let hH = profH * archH * maskH;
  let hV = profV * archV * maskV;
  let rawH = clamp(max(hH, hV), 0.0, 1.0);
  let rawMask = clamp(max(maskH, maskV), 0.0, 1.0);
  let bf = band(1.0, fp);
  return vec2f(mix(0.42, rawH, bf), mix(0.62, rawMask, bf));
}
/** Seamless triplanar woven metallic wire mesh (zero UV seams, zero pole NaNs). */
fn triplanarWireMesh(p: vec3f, nl: vec3f, s: f32, fp: f32) -> vec2f {
  let q = (p * 1.8) / s;
  let w = triplanarWeights(nl);
  let mfp = fp * 1.35;
  var acc = vec2f(0.0);
  var ws = 0.0;
  if (w.x > 1e-3) { acc += wireMeshPlane(q.yz, mfp) * w.x; ws += w.x; }
  if (w.y > 1e-3) { acc += wireMeshPlane(q.xz, mfp) * w.y; ws += w.y; }
  if (w.z > 1e-3) { acc += wireMeshPlane(q.xy, mfp) * w.z; ws += w.z; }
  return acc / max(ws, 1e-6);
}
/** The finish's relief at a point of the mesh's frame (nl its normal there), in units of its scale (0–1 about); fp the
 *  pixel's footprint in the same units. */
/** Domain-warped 3D growth-ring wood fiber and fine open-pore grain oriented along finish axis a.
 *  Returns (ring 0..1 latewood..earlywood, pore 0..1 open pore mask). */
fn woodGrainEval(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32) -> vec2f {
  let u = crossAxis(a);
  let v = cross(a, u);
  let q = vec3f(dot(p, u), dot(p, v), dot(p, a)) / s;
  let warp = fbm(vec3f(q.x * 0.28, q.y * 0.28, q.z * 0.045), 3, fp * 0.35);
  let radial = length(q.xy + vec2f(3.2, -1.7)) * 0.95 + warp * 2.4;
  let ringWave = sin(radial * 6.2831853);
  let ring = smoothstep(-0.45, 0.55, ringWave) * band(1.4, fp) + 0.5 * (1.0 - band(1.4, fp));
  let fineWarp = vnoise(vec3f(q.x * 1.6, q.y * 1.6, q.z * 0.14)) * 0.6;
  let fiber = vnoise(vec3f(q.x * 5.2 + fineWarp, q.y * 5.2, q.z * 0.42)) * band(2.4, fp) + 0.5 * (1.0 - band(2.4, fp));
  let pore = smoothstep(0.68, 0.92, fiber) * band(2.8, fp);
  let endBlend = smoothstep(0.75, 0.96, abs(dot(nl, a)));
  return vec2f(clamp(mix(ring, ring * 0.85 + fiber * 0.15, endBlend), 0.0, 1.0), pore);
}
fn relief(kind: u32, p: vec3f, nl: vec3f, a: vec3f, o: vec3f, s: f32, fp: f32) -> f32 {
  let q = p / s;
  let rel = p - o;
  let along = dot(rel, a) / s;
  let radial = rel - dot(rel, a) * a;
  let b1 = select(band(1.0, fp), 1.0 - smoothstep(0.18, 0.44, fp), kind == 4u);
  switch kind {
    case 1u: { return fbm(q, 3, fp); }
    case 2u: { return fbm(q, 4, fp) + 0.35 * smoothstep(0.62, 0.8, vnoise(q * 0.7 + vec3f(5.0))) * band(0.7, fp); }
    case 3u: { return 0.5 + 0.35 * cos(6.2831853 * along) * b1 + 0.15 * vnoise(q * 3.0) * band(3.0, fp); }
    case 4u: { return 0.5 + 0.4 * cos(6.2831853 * (length(radial) / s + along)) * b1 + 0.1 * vnoise(q * 4.0) * band(4.0, fp); }
    case 5u: {
      let b = crossAxis(a);
      return (vnoise(vec3f(along * 0.03, dot(rel, b) / s, dot(rel, cross(a, b)) / s)) * 0.7 * b1 + 0.3 * vnoise(q * vec3f(0.2, 2.0, 2.0)) * band(2.0, fp));
    }
    case 6u: { return triplanarKnurl(p, nl, s, fp); }
    case 7u: { return vnoise(q) * 0.7 * b1 + 0.3 * vnoise(q * 2.7) * band(2.7, fp); }
    case 8u: { return triplanarCarbon(p, nl, s, fp).x; }
    case 9u: { return triplanarBrushed(p, nl, a, s, fp); }
    case 10u: { return triplanarCastGrain(p, nl, s, fp); }
    case 11u: { return triplanarLeather(p, nl, s, fp).x; }
    case 12u: { return triplanarBeadBlasted(p, s, fp); }
    case 13u: { return straightKnurlEval(p, nl, a, o, s, fp * s).x; }
    case 14u: { return triplanarWireMesh(p, nl, s, fp).x; }
    case 15u: {
      let wd = woodGrainEval(p - o, nl, a, s, fp);
      return wd.x * 0.55 - wd.y * 0.65;
    }
    default: { return 0.0; }
  }
}
/** Each kind's depth (the relief's slope into the normal at strength 1), roughness added, and anisotropy. */
fn finishLook(kind: u32) -> vec3f {
  switch kind {
    case 1u: { return vec3f(0.35, 0.10, 0.0); }
    case 2u: { return vec3f(0.9, 0.22, 0.0); }
    case 3u: { return vec3f(0.3, 0.02, 0.45); }
    case 4u: { return vec3f(0.18, 0.02, 0.82); }
    case 5u: { return vec3f(0.08, 0.04, 0.75); }
    case 6u: { return vec3f(1.15, 0.08, 0.0); }
    case 7u: { return vec3f(0.3, 0.25, 0.0); }
    case 8u: { return vec3f(0.52, 0.04, 0.65); }
    case 9u: { return vec3f(0.24, 0.04, 0.62); }
    case 10u: { return vec3f(0.88, 0.14, 0.0); }
    case 11u: { return vec3f(0.72, 0.10, 0.0); }
    case 12u: { return vec3f(0.022, 0.035, 0.0); }
    case 13u: { return vec3f(0.78, 0.03, 0.48); }
    case 14u: { return vec3f(1.10, 0.06, 0.0); }
    case 15u: { return vec3f(0.14, 0.04, 0.0); }
    default: { return vec3f(0.0); }
  }
}
fn finishLayer(local: vec3f, n: vec3f, rough0: f32, footprint: f32) -> Layer {
  var layer = plainLayer(n, rough0);
  layer.coat = object.finish.w;
  layer.coatRough = object.finishAxis.w;
  layer.film = object.finishOrigin.w;
  let kind = u32(object.finish.x + 0.5);
  if (kind == 0u) { return layer; }
  let s = max(object.finish.y, 1e-6);
  let aLen2 = dot(object.finishAxis.xyz, object.finishAxis.xyz);
  let a = select(vec3f(0.0, 0.0, 1.0), object.finishAxis.xyz * inverseSqrt(max(aLen2, 1e-12)), aLen2 > 1e-12);
  let o = object.finishOrigin.xyz;
  let look = finishLook(kind);
  let k = object.finish.z;
  // Use slightly tighter effective footprint scaling for triplanar procedural finishes so curved silhouettes stay crisp,
  // while keeping leather_grain (11u) properly Nyquist-filtered to prevent RT moire (#6017).
  let fpScale = select(select(1.0, 0.42, kind >= 8u || kind == 6u), 0.65, kind == 11u);
  let fp = (footprint * fpScale) / s;
  // Strictly pre-Nyquist band-limit concentric turned grooves (4u) so RT never produces concentric moire (#6054),
  // while keeping radial azimuthal anisotropy (aniso = 0.82) at full strength for sunburst/butterfly sheen.
  let fade = select(select(band(1.0, fp), band(0.45, fp), kind == 11u), 1.0 - smoothstep(0.18, 0.44, fp), kind == 4u);
  let r = meshAxes();
  let nl = normalize(transpose(r) * n);
  if (kind == 13u) {
    let kn = straightKnurlEval(local, nl, a, o, s, footprint);
    let knFade = kn.w;
    let eff = knFade * k * kn.z;
    if (kn.z > 1e-4 && knFade > 0.0) {
      let rawT = cross(a, nl);
      let tLen2 = dot(rawT, rawT);
      if (tLen2 > 1e-10) {
        let tangent = rawT * inverseSqrt(tLen2);
        layer.n = normalize(r * normalize(nl - look.x * eff * kn.y * tangent));
        if (dot(layer.n, n) < 0.05) { layer.n = n; }
      }
      let axT = r * (a - dot(a, nl) * nl);
      if (dot(axT, axT) > 1e-12) { layer.along = normalize(axT); layer.aniso = look.z * eff; }
    }
    layer.albedoScale = mix(1.0, mix(0.84, 1.14, kn.x), eff);
    layer.rough = clamp(rough0 + mix(0.06, -0.05, kn.x) * k * kn.z + (1.0 - knFade) * 0.04 * k * kn.z, 0.04, 1.0);
    return layer;
  }
  let h0 = relief(kind, local, nl, a, o, s, fp);
  if (fade > 0.0) {
    let e = select(select(select(select(0.12 * s, 0.18 * s, kind == 8u || kind == 6u || kind == 11u), 0.10 * s, kind == 9u), 0.22 * s, kind == 15u), 0.055 * s, kind == 12u);
    let g = vec3f(relief(kind, local + vec3f(e, 0.0, 0.0), nl, a, o, s, fp) - h0, relief(kind, local + vec3f(0.0, e, 0.0), nl, a, o, s, fp) - h0, relief(kind, local + vec3f(0.0, 0.0, e), nl, a, o, s, fp) - h0) / (e / s);
    let gt = g - dot(g, nl) * nl;
    layer.n = normalize(r * normalize(nl - look.x * k * fade * gt));
    if (dot(layer.n, n) < 0.05) { layer.n = n; }
  }
  layer.rough = clamp(rough0 + look.y * k + (1.0 - fade) * look.x * k * 0.25, 0.04, 1.0);
  if (kind == 8u) {
    let carb = triplanarCarbon(local, nl, s, fp);
    layer.albedoScale = mix(1.0, carb.y, fade * k);
    layer.rough = clamp(rough0 + mix(0.07, -0.04, carb.x) * k + (1.0 - fade) * 0.05 * k, 0.04, 1.0);
    // Flip anisotropic fiber orientation smoothly between warp and weft tows (zero seam jump at blend = 0.5).
    let an = abs(nl);
    let uAxis = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), an.x >= an.y && an.x >= an.z);
    let vAxis = select(select(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), an.y >= an.z), vec3f(0.0, 0.0, 1.0), an.x >= an.y && an.x >= an.z);
    let dirl = select(vAxis, uAxis, carb.z >= 0.5);
    let d = r * (dirl - dot(dirl, nl) * nl);
    let anisoMix = abs(carb.z * 2.0 - 1.0);
    if (dot(d, d) > 1e-12) { layer.along = normalize(d); layer.aniso = look.z * anisoMix * fade * k; }
    return layer;
  }
  if (kind == 4u) {
    layer.albedoScale = mix(1.0, mix(0.93, 1.06, h0), fade * k);
  } else if (kind == 9u) {
    let brFade = band(3.0, fp);
    layer.albedoScale = mix(1.0, mix(0.88, 1.10, h0), brFade * k);
    layer.rough = clamp(rough0 + mix(-0.04, 0.09, 1.0 - h0) * k + (1.0 - brFade) * 0.03 * k, 0.04, 1.0);
  } else if (kind == 10u) {
    layer.albedoScale = mix(1.0, mix(0.91, 1.06, h0), fade * k);
    layer.rough = clamp(rough0 + (0.10 + (0.5 - h0) * 0.12) * k + (1.0 - fade) * 0.07 * k, 0.04, 1.0);
  } else if (kind == 11u) {
    let leath = triplanarLeather(local, nl, s, fp);
    let tone = clamp(leath.x * 0.55 + leath.y * 0.45, 0.0, 1.0);
    layer.albedoScale = mix(1.0, mix(0.74, 1.10, tone), fade * k);
    layer.rough = clamp(rough0 + mix(0.24, -0.09, clamp(leath.x * 0.65 + leath.y * 0.35, 0.0, 1.0)) * k + (1.0 - fade) * 0.08 * k, 0.04, 1.0);
  } else if (kind == 12u) {
    layer.albedoScale = mix(1.0, mix(0.975, 1.025, h0), fade * k);
    layer.rough = clamp(rough0 + (0.045 + (0.5 - h0) * 0.065) * k + (1.0 - fade) * 0.025 * k, 0.04, 1.0);
  } else if (kind == 14u) {
    let wm = triplanarWireMesh(local, nl, s, fp);
    let wireAlbedo = mix(1.08, 1.72, wm.x);
    let cavityAlbedo = 0.03;
    layer.albedoScale = mix(1.0, mix(cavityAlbedo, wireAlbedo, wm.y), fade * k);
    let wireRough = mix(0.02, -0.09, wm.x);
    let cavityRough = 0.76;
    layer.rough = clamp(rough0 + mix(cavityRough, wireRough, wm.y) * k + (1.0 - fade) * 0.10 * k, 0.04, 1.0);
  } else if (kind == 15u) {
    let wd = woodGrainEval(local - o, nl, a, s, fp);
    let woodAlb = mix(0.54, 1.18, wd.x) * (1.0 - wd.y * 0.30);
    layer.albedoScale = mix(1.0, woodAlb, fade * k);
    layer.rough = clamp(rough0 + (mix(0.14, -0.05, wd.x) + wd.y * 0.16) * k + (1.0 - fade) * 0.06 * k, 0.04, 1.0);
  } else if (kind == 6u) {
    layer.albedoScale = mix(1.0, mix(0.78, 1.10, h0), fade * k);
    layer.rough = clamp(rough0 + (0.04 + (1.0 - h0) * 0.14) * k + (1.0 - fade) * 0.06 * k, 0.04, 1.0);
  }
  if (look.z > 0.0) {
    // (The marks' direction on the surface: machined lines run across the axis, a turned groove round it, a brush along it.)
    var dirl = a;
    var anisoScale = 1.0;
    if (kind == 3u) { dirl = cross(nl, a); }
    if (kind == 4u) {
      let rel = local - o;
      let rad = rel - dot(rel, a) * a;
      let radLen2 = dot(rad, rad);
      if (radLen2 > 1e-12) {
        dirl = cross(a, rad);
        anisoScale = smoothstep(0.0, 0.25 * s, sqrt(radLen2));
      } else {
        dirl = vec3f(0.0);
        anisoScale = 0.0;
      }
    }
    if (kind == 9u) {
      // Smoothly blend circumferential tangent around finish axis a into crossAxis(a) across axis poles (no disc seam).
      let u = crossAxis(a);
      let v = cross(a, u);
      let poleBlend = smoothstep(0.55, 0.88, abs(dot(nl, a)));
      let dH = cross(nl, a);
      let dT = u - nl * dot(u, nl);
      let hLen2 = dot(dH, dH);
      let tLen2 = dot(dT, dT);
      let dHn = dH * inverseSqrt(max(hLen2, 1e-12));
      let dTn = dT * inverseSqrt(max(tLen2, 1e-12));
      dirl = mix(select(v, dHn, hLen2 > 1e-6), select(v, dTn, tLen2 > 1e-6), poleBlend);
    }
    let d = r * (dirl - dot(dirl, nl) * nl);
    if (anisoScale > 0.0 && dot(d, d) > 1e-12) { layer.along = normalize(d); layer.aniso = look.z * anisoScale; }
  }
  return layer;
}
/** Anisotropic GGX (Burley): rougher across the marks than along them. */
fn ggxAniso(n: vec3f, h: vec3f, t: vec3f, a: f32, k: f32) -> f32 {
  let b = cross(n, t);
  let at = max(a * (1.0 - k), 0.002);
  let ab = max(a * (1.0 + k), 0.002);
  let x = dot(t, h) / at;
  let y = dot(b, h) / ab;
  let z = dot(n, h);
  let d = x * x + y * y + z * z;
  return 1.0 / (PI * at * ab * d * d);
}
/** Physical single-layer Airy thin-film reflectance (air n0=1, coating n1, substrate n2)
 *  evaluated at sRGB wavelengths [630, 532, 465] nm. Strictly energy-conserving in [0, 1]. */
fn thinFilmAiry(cosIIn: f32, film: f32, nBase: f32) -> vec3f {
  let cosI = clamp(cosIIn, 0.0, 1.0);
  let f = clamp(film, 0.0, 1.0);
  let n1 = mix(1.38, 1.92, smoothstep(0.35, 0.90, f));
  let n2 = clamp(nBase, 1.2, 2.5);
  let sin2I = max(0.0, 1.0 - cosI * cosI);
  let cosT1 = sqrt(max(0.0, 1.0 - sin2I / (n1 * n1)));
  let cosT2 = sqrt(max(0.0, 1.0 - sin2I / (n2 * n2)));
  let r01s = (cosI - n1 * cosT1) / max(cosI + n1 * cosT1, 1e-6);
  let r12s = (n1 * cosT1 - n2 * cosT2) / max(n1 * cosT1 + n2 * cosT2, 1e-6);
  let r01p = (n1 * cosI - cosT1) / max(n1 * cosI + cosT1, 1e-6);
  let r12p = (n2 * cosT1 - n1 * cosT2) / max(n2 * cosT1 + n1 * cosT2, 1e-6);
  let dNm = mix(190.0, 385.0, f);
  let phi = (4.0 * PI * n1 * dNm * cosT1) / vec3f(630.0, 532.0, 465.0);
  let c = cos(phi);
  let r01s2 = r01s * r01s;
  let r12s2 = r12s * r12s;
  let sCross = 2.0 * r01s * r12s * c;
  let rs = (vec3f(r01s2 + r12s2) + sCross) / max(vec3f(1.0 + r01s2 * r12s2) + sCross, vec3f(1e-6));
  let r01p2 = r01p * r01p;
  let r12p2 = r12p * r12p;
  let pCross = 2.0 * r01p * r12p * c;
  let rp = (vec3f(r01p2 + r12p2) + pCross) / max(vec3f(1.0 + r01p2 * r12p2) + pCross, vec3f(1e-6));
  return clamp(0.5 * (rs + rp), vec3f(0.0), vec3f(1.0));
}
/** The oil film's tint (energy-conserving thin-film interference bounded strictly <= 1.0). */
fn filmTint(nov: f32, film: f32, world: vec3f) -> vec3f {
  let thick = 1.2 + 0.8 * vnoise(meshPoint(world) * 0.05);
  let t = 0.5 + 0.5 * cos(6.2831853 * (thick * (1.0 - 0.6 * nov) + vec3f(0.0, 0.33, 0.67)));
  return mix(vec3f(1.0), 0.45 + 0.55 * t, clamp(film, 0.0, 1.0) * (0.35 + 0.65 * pow(1.0 - nov, 2.0)));
}
/** Analytical directional albedo E_ss(nov, a) for height-correlated Smith GGX (a = rough^2),
 *  bounded to [0.15, 1.0] and NaN-safe for energy-conserving multiscattering compensation. */
fn ggxDirAlbedo(nov: f32, a: f32) -> f32 {
  let mc = clamp(nov, 0.0, 1.0);
  let ac = clamp(a, 0.0, 1.0);
  let a2 = ac * ac;
  let g = (mc * ac) / (mc * mc + a2 + 1e-4);
  let e = 1.0 - (a2 * (0.19 + 2.42 * mc)) / (1.0 + 1.50 * a2 + 1.62 * mc) - 0.10 * g * (1.0 - 0.5 * ac);
  return clamp(e, 0.15, 1.0);
}
fn brdfLayered(v: vec3f, l: vec3f, base: vec3f, metallic: f32, a: f32, layer: Layer, tint: vec3f) -> vec3f {
  let n = layer.n;
  let h = normalize(v + l);
  let nol = max(dot(n, l), 0.0);
  let nov = max(dot(n, v), 1e-4);
  let f0 = mix(vec3f(0.04), base, metallic) * tint;
  let f = schlick(f0, max(dot(v, h), 0.0));
  var dist = ggx(max(dot(n, h), 0.0), a);
  if (layer.aniso > 0.0) { dist = ggxAniso(n, h, layer.along, a, layer.aniso); }
  let eGgx = ggxDirAlbedo(nov, a);
  let fMs = vec3f(1.0) + clamp(f0, vec3f(0.0), vec3f(1.0)) * (1.0 / eGgx - 1.0);
  // Avoid double-stacking dielectric air-interface Fresnel under an active clear coat (matches raster shadeLayered).
  let baseSpecScale = 1.0 - layer.coat * (1.0 - metallic) * 0.75;
  let spec = dist * smith(nov, nol, a) * f * fMs * baseSpecScale;
  let specEnergy = clamp(f * fMs * baseSpecScale, vec3f(0.0), vec3f(1.0));
  let diffuse = (vec3f(1.0) - specEnergy) * (1.0 - metallic) * base / PI;
  var c = (diffuse + spec) * nol;
  if (layer.coat > 0.0) {
    // (The coat: a smooth dielectric over everything, on the surface's own normal; what it reflects the base doesn't get.)
    let cn = layer.coatN;
    let cnol = max(dot(cn, l), 0.0);
    let ca = layer.coatRough * layer.coatRough;
    let fc = schlick(vec3f(0.04), max(dot(v, h), 0.0)).x * layer.coat;
    c = c * (1.0 - fc) + vec3f(ggx(max(dot(cn, h), 0.0), ca) * smith(max(dot(cn, v), 1e-4), cnol, ca) * fc * cnol);
  }
  return c;
}
`;

/** Raster-only coordinate restoration; the trace material and its shared WGSL stay unchanged. */
export const rasterMaterialLayerWGSL = materialLayerWGSL.replace(
  'return transpose(r) * (world - object.model[3].xyz) / max(dot(r[0], r[0]), 1e-30);',
  `let local = transpose(r) * (world - object.model[3].xyz) / max(dot(r[0], r[0]), 1e-30);
  if (frame.origin.w == 0.0) { return local; }
  return local + transpose(r) * (r * object.meshOrigin.xyz) / max(dot(r[0], r[0]), 1e-30);`,
);
