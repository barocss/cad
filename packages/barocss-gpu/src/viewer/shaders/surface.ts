// The viewer's WGSL: surface (R2c: shaders.ts split by program, shaders.ts the facade).
import { common, MAX_DIRECTIONAL, MAX_SPOT } from './common.js';
import { rasterMaterialLayerWGSL } from './material-layer.js';
import { productStudioWGSL } from './product-studio.js';

/**
 * A shader material's part of the surface shader: WGSL declarations, and an expression of the linear
 * base colour (vec3<f32>) with uv, world and normal (and any aliases of them) and materialParams in scope.
 */
export interface SurfaceShader { declarations?: string; expression: string; aliases?: Readonly<Record<string, 'uv' | 'world' | 'normal'>> }
const DEFAULT_PARAMS = 'struct MaterialParams {\n  slot: array<vec4<f32>, 4>,\n}\n';

/** The surface shader, with a shader material's colour when one is given. */
export const surfaceWGSL = (custom?: SurfaceShader, capSamples = false, refract = false): string => common + (custom?.declarations ?? '') + (/struct\s+MaterialParams\b/.test(custom?.declarations ?? '') ? '' : DEFAULT_PARAMS) + /* wgsl */ `
// The material's colour map (a white texel when it has none), sRGB-decoded by its format, and the
// 64 bytes of a shader material's parameters.
@group(2) @binding(0) var map: texture_2d<f32>;
@group(2) @binding(1) var mapSampler: sampler;
@group(2) @binding(2) var<uniform> materialParams: MaterialParams;
@group(2) @binding(3) var pbrNormalMap: texture_2d<f32>;
@group(2) @binding(4) var pbrNormalSampler: sampler;
@group(2) @binding(5) var pbrRoughnessMap: texture_2d<f32>;
@group(2) @binding(6) var pbrRoughnessSampler: sampler;
@group(2) @binding(7) var pbrMetallicMap: texture_2d<f32>;
@group(2) @binding(8) var pbrMetallicSampler: sampler;
struct PbrMapParams { normalScale: vec2f, flags: u32, _pad: u32 }
@group(2) @binding(9) var<uniform> pbrMaps: PbrMapParams;
fn shaderColor(uv: vec2f, world: vec3f, normal: vec3f) -> vec3f {
${Object.entries(custom?.aliases ?? {}).map(([name, from]) => `  let ${name} = ${from};
`).join('')}  return ${custom ? custom.expression : 'vec3f(1.0)'};
}
struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) ${capSamples ? '@interpolate(perspective, sample) ' : ''}world: vec3f,
  @location(1) normal: vec3f,
  @location(2) color: vec4f,
  @location(3) uv: vec2f,
  // A colour map's scalar (G6; 0 elsewhere).
  @location(4) scalar: f32,${capSamples ? `
  // The triangle's key in the caps' samples (probeKey).
  @location(5) @interpolate(flat) key: u32,` : ''}
}
@vertex fn vs(@location(0) position: vec3f, @location(1) normal: vec3f, @location(2) color: vec4f, inst: Instance, @location(8) uv: vec2f${capSamples ? ', @builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32' : ''}) -> VOut {
  var o: VOut;${capSamples ? `
  o.key = probeKey(vi, ii);` : ''}
  let world = object.model * instanceMatrix(inst) * vec4f(position, 1.0);
  o.clip = frame.viewProj * world;
  o.world = world.xyz;
  o.normal = (object.normalMatrix * vec4f(instanceNormal(inst, normal), 0.0)).xyz;
  o.color = color * inst.color * object.color;
  o.uv = uv;
  o.scalar = 0.0;
  return o;
}
// A colour-mapped mesh (G6): position, normal, instance and its scalar; no vertex colour or uv.
@vertex fn vsMap(@location(0) position: vec3f, @location(1) normal: vec3f, inst: Instance, @location(9) scalar: f32) -> VOut {
  var o: VOut;
  let world = object.model * instanceMatrix(inst) * vec4f(position, 1.0);
  o.clip = frame.viewProj * world;
  o.world = world.xyz;
  o.normal = (object.normalMatrix * vec4f(instanceNormal(inst, normal), 0.0)).xyz;
  o.color = vec4f(1.0);
  o.uv = vec2f(0.0);
  o.scalar = scalar;
  return o;
}

const PI = 3.14159265359;
fn ggx(noh: f32, a: f32) -> f32 { let a2 = a * a; let f = (noh * a2 - noh) * noh + 1.0; return a2 / (PI * f * f); }
fn smith(nov: f32, nol: f32, a: f32) -> f32 {
  let a2 = a * a;
  let gv = nol * sqrt(nov * nov * (1.0 - a2) + a2);
  let gl = nov * sqrt(nol * nol * (1.0 - a2) + a2);
  return 0.5 / max(gv + gl, 1e-5);
}
// Metadata slots stay fixed; physical layers contain only active shadows in slot order.
fn shadowLayerIndex(light: u32) -> i32 {
  return i32(countOneBits(frame.shadowActive.x & ((1u << light) - 1u)));
}
// G15b: a Poisson disc of 16 taps (unit radius) for the soft shadows' blocker search and filter.
const DISC = array<vec2f, 16>(vec2f(-0.942, -0.399), vec2f(0.946, -0.769), vec2f(-0.094, -0.929), vec2f(0.345, 0.294),
  vec2f(-0.916, 0.458), vec2f(-0.815, -0.879), vec2f(-0.383, 0.277), vec2f(0.975, 0.756), vec2f(0.443, -0.975),
  vec2f(0.537, -0.474), vec2f(-0.265, -0.419), vec2f(0.792, 0.191), vec2f(-0.242, 0.997), vec2f(-0.814, 0.914),
  vec2f(0.200, 0.786), vec2f(0.144, -0.141));
/**
 * G15b's soft shadow (PCSS): the blockers' mean depth found round the point, the penumbra's width from how far behind them
 * it lies (shadow.params.w: uv per unit of depth, the light's angular size), then that wide a filter of 16 taps, the disc
 * turned per point so its pattern becomes noise.
 */
fn softShadowAt(uv: vec2f, z: f32, world: vec3f, light: u32) -> f32 {
  let params = frame.shadowLights[light].params;
  let layer = shadowLayerIndex(light);
  let texel = params.y;
  let size = vec2f(textureDimensions(shadowMap));
  let a = fract(sin(dot(world, vec3f(12.9898, 78.233, 37.719))) * 43758.5453) * 6.2831853;
  let rot = mat2x2f(cos(a), sin(a), -sin(a), cos(a));
  let search = clamp(z * params.w, 2.0 * texel, 24.0 * texel);
  var blockers = 0.0;
  var count = 0.0;
  for (var i = 0; i < 16; i++) {
    let q = clamp(uv + rot * DISC[i] * search, vec2f(0.0), vec2f(1.0));
    let d = textureLoad(shadowMap, min(vec2i(q * size), vec2i(size) - 1), layer, 0);
    if (d < z) { blockers += d; count += 1.0; }
  }
  if (count == 0.0) { return 1.0; }
  let radius = clamp((z - blockers / count) * params.w, texel, 32.0 * texel);
  var lit = 0.0;
  for (var i = 0; i < 16; i++) { lit += textureSampleCompareLevel(shadowMap, shadowSampler, uv + rot * DISC[i] * radius, layer, z); }
  return lit / 16.0;
}
// Standard perspective depth -> actual axial distance. The equivalent n*f formula can overflow.
fn spotShadowDistance(depth: f32, params: vec4f) -> f32 {
  let ratio = params.x / params.y;
  return clamp(params.x / max(1.0 - depth * (1.0 - ratio), ratio), params.x, params.y);
}
// A world-space disk projects to .5*focal*R*(zr-zb)/(zb*zr) UV units.
// Keep products in their mantissas until the texel cap is known, including maximum finite f32 inputs.
fn spotShadowRadius(params: vec4f, blocker: f32, receiver: f32, limit: f32) -> f32 {
  let gap = max(1.0 - blocker / receiver, 0.0);
  if (!(gap > 0.0)) { return 0.0; }
  let r = frexp(params.w); let f = frexp(params.z); let g = frexp(gap); let z = frexp(blocker);
  let value = frexp(0.5 * r.fract * f.fract * g.fract / z.fract);
  let exponent = r.exp + f.exp + g.exp - z.exp + value.exp;
  let bound = frexp(limit);
  if (exponent > bound.exp || (exponent == bound.exp && value.fract >= bound.fract)) { return limit; }
  return ldexp(value.fract, exponent);
}
// Spot PCSS uses perspective distances; directional PCSS keeps its existing linear-depth formula above.
fn softSpotShadowAt(uv: vec2f, depth: f32, reference: f32, world: vec3f, light: u32) -> f32 {
  let params = frame.spotShadowParams[light - ${MAX_DIRECTIONAL}u];
  let receiver = spotShadowDistance(depth, params);
  let layer = shadowLayerIndex(light);
  let texel = frame.shadowLights[light].params.y;
  let size = vec2f(textureDimensions(shadowMap));
  let angle = fract(sin(dot(fract(world), vec3f(12.9898, 78.233, 37.719))) * 43758.5453) * 6.2831853;
  let rot = mat2x2f(cos(angle), sin(angle), -sin(angle), cos(angle));
  let search = max(2.0 * texel, spotShadowRadius(params, params.x, receiver, 24.0 * texel));
  var mean = 0.0;
  var count = 0.0;
  for (var i = 0; i < 16; i++) {
    let q = uv + rot * DISC[i] * search;
    if (!(all(q >= vec2f(0.0)) && all(q <= vec2f(1.0)))) { continue; }
    let d = textureLoad(shadowMap, min(vec2i(q * size), vec2i(size) - 1), layer, 0);
    if (d >= 0.0 && d < 1.0 && d < reference) {
      let blocker = spotShadowDistance(d, params);
      if (blocker > 0.0 && blocker < receiver) {
        count += 1.0;
        mean += (blocker - mean) / count;
      }
    }
  }
  if (count == 0.0) { return 1.0; }
  let radius = max(texel, spotShadowRadius(params, mean, receiver, 32.0 * texel));
  var lit = 0.0;
  for (var i = 0; i < 16; i++) {
    let q = uv + rot * DISC[i] * radius;
    if (!(all(q >= vec2f(0.0)) && all(q <= vec2f(1.0)))) { lit += 1.0; }
    else { lit += textureSampleCompareLevel(shadowMap, shadowSampler, q, layer, reference); }
  }
  return lit / 16.0;
}
/** Lit share (0–1) of a point by the shadow map: 3×3 percentage-closer filtering, or soft (PCSS) when the light has a size. */
fn shadowAt(world: vec3f, n: vec3f, light: u32) -> f32 {
  let shadow = frame.shadowLights[light];
  let p = shadow.viewProj * vec4f(world + n * shadow.params.x, 1.0);
  if (p.w <= 0.0) { return 1.0; }
  let q = p.xyz / p.w;
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || q.z < 0.0 || q.z > 1.0) { return 1.0; }
  if (light < ${MAX_DIRECTIONAL}u && shadow.params.w > 0.0) { return softShadowAt(uv, q.z - shadow.params.z, world, light); }
  if (light >= ${MAX_DIRECTIONAL}u && light < ${MAX_DIRECTIONAL + MAX_SPOT}u && frame.spotShadowParams[light - ${MAX_DIRECTIONAL}u].w > 0.0) {
    return softSpotShadowAt(uv, q.z, q.z - shadow.params.z, world, light);
  }
  let layer = shadowLayerIndex(light);
  var lit = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      lit += textureSampleCompareLevel(shadowMap, shadowSampler, uv + vec2f(f32(x), f32(y)) * shadow.params.y, layer, q.z - shadow.params.z);
    }
  }
  return lit / 9.0;
}
// Point faces are +X, -X, +Y, -Y, +Z, -Z. Equal major axes choose X, then Y, then Z.
fn pointShadowFace(ray: vec3f) -> u32 {
  let a = abs(ray);
  if (a.x >= a.y && a.x >= a.z) { return select(1u, 0u, ray.x >= 0.0); }
  if (a.y >= a.z) { return select(3u, 2u, ray.y >= 0.0); }
  return select(5u, 4u, ray.z >= 0.0);
}
// RH views use up -Y, -Y, +Z, -Z, -Y, -Y; framebuffer UV flips the projected Y axis.
fn pointShadowRay(face: u32, uv: vec2f) -> vec3f {
  let q = uv * 2.0 - 1.0;
  switch face {
    case 0u: { return vec3f(1.0, q.y, -q.x); }
    case 1u: { return vec3f(-1.0, q.y, q.x); }
    case 2u: { return vec3f(q.x, 1.0, -q.y); }
    case 3u: { return vec3f(q.x, -1.0, q.y); }
    case 4u: { return vec3f(q.x, q.y, 1.0); }
    default: { return vec3f(-q.x, q.y, -1.0); }
  }
}
fn pointShadowTap(ray: vec3f, radius: f32, eye: vec3f) -> f32 {
  let slot = ${MAX_DIRECTIONAL + MAX_SPOT}u + pointShadowFace(ray);
  let shadow = frame.shadowLights[slot];
  let p = shadow.viewProj * vec4f(eye + normalize(ray) * radius, 1.0);
  if (!(p.w > 0.0)) { return 1.0; }
  let q = p.xyz / p.w;
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  if (!(all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0)) && q.z >= 0.0 && q.z <= 1.0)) { return 1.0; }
  let size = vec2i(textureDimensions(shadowMap));
  let pixel = clamp(vec2i(uv * vec2f(size)), vec2i(0), size - vec2i(1));
  let depth = textureLoad(shadowMap, pixel, shadowLayerIndex(slot), 0);
  return select(0.0, 1.0, q.z - shadow.params.z < depth);
}
// Point-only 3x3 binary PCF. Cross-face taps use the same radial receiver distance, not edge-clamped samples.
fn pointShadowAt(world: vec3f, n: vec3f) -> f32 {
  let selected = frame.shadowActive.y;
  if (selected == 0u || selected > frame.counts.y || (frame.shadowActive.x & 0x3f00u) != 0x3f00u) { return 1.0; }
  let light = frame.points[selected - 1u];
  if (light.position.w > 0.0 && distance(world, light.position.xyz) >= light.position.w) { return 1.0; }
  let receiver = world + n * frame.shadowLights[${MAX_DIRECTIONAL + MAX_SPOT}].params.x;
  let delta = receiver - light.position.xyz;
  let largest = max(max(abs(delta.x), abs(delta.y)), abs(delta.z));
  if (!(largest > 0.0) || (bitcast<u32>(largest) & 0x7f800000u) == 0x7f800000u) { return 1.0; }
  let exponent = frexp(largest).exp;
  let radius = ldexp(length(ldexp(delta, vec3i(-exponent))), exponent);
  if (!(radius > 0.0) || (bitcast<u32>(radius) & 0x7f800000u) == 0x7f800000u) { return 1.0; }
  let face = pointShadowFace(delta);
  let shadow = frame.shadowLights[${MAX_DIRECTIONAL + MAX_SPOT}u + face];
  let p = shadow.viewProj * vec4f(receiver, 1.0);
  if (!(p.w > 0.0)) { return 1.0; }
  let q = p.xyz / p.w;
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  if (!(all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0)) && q.z >= 0.0 && q.z <= 1.0)) { return 1.0; }
  var lit = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let ray = pointShadowRay(face, uv + vec2f(f32(x), f32(y)) * shadow.params.y);
      lit += pointShadowTap(ray, radius, light.position.xyz);
    }
  }
  return lit / 9.0;
}
// A cube texel stores axial standard depth; its face ray converts that distance to radial distance.
fn pointShadowDistance(depth: f32, ray: vec3f) -> f32 {
  let params = frame.pointShadowParams;
  let ratio = params.x / params.y;
  let axial = clamp(params.x / max(1.0 - depth * (1.0 - ratio), ratio), params.x, params.y);
  return axial * (length(ray) / max(max(abs(ray.x), abs(ray.y)), abs(ray.z)));
}
// World emitter radius -> tangent slope R*(zr-zb)/(zb*zr), bounded before any large product is formed.
fn pointShadowAngle(radius: f32, blocker: f32, receiver: f32) -> f32 {
  let gap = max(1.0 - blocker / receiver, 0.0);
  if (!(gap > 0.0)) { return 0.0; }
  let r = frexp(radius); let g = frexp(gap); let z = frexp(blocker);
  let value = frexp(r.fract * g.fract / z.fract);
  let exponent = r.exp + g.exp - z.exp + value.exp;
  if (exponent >= -1) { return 0.25; }
  return ldexp(value.fract, exponent);
}
fn pointShadowBlocker(ray: vec3f, radius: f32, eye: vec3f) -> f32 {
  let face = pointShadowFace(ray);
  let slot = ${MAX_DIRECTIONAL + MAX_SPOT}u + face;
  let shadow = frame.shadowLights[slot];
  let p = shadow.viewProj * vec4f(eye + normalize(ray) * radius, 1.0);
  if (!(p.w > 0.0)) { return 0.0; }
  let q = p.xyz / p.w;
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  if (!(all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0)) && q.z >= 0.0 && q.z <= 1.0)) { return 0.0; }
  let size = vec2i(textureDimensions(shadowMap));
  let pixel = clamp(vec2i(uv * vec2f(size)), vec2i(0), size - vec2i(1));
  let depth = textureLoad(shadowMap, pixel, shadowLayerIndex(slot), 0);
  if (!(depth >= 0.0 && depth < 1.0)) { return 0.0; }
  let texelRay = pointShadowRay(face, (vec2f(pixel) + 0.5) / vec2f(size));
  let params = frame.pointShadowParams;
  let receiverAxial = radius / (length(texelRay) / max(max(abs(texelRay.x), abs(texelRay.y)), abs(texelRay.z)));
  if (!(receiverAxial >= params.x && receiverAxial <= params.y) || (bitcast<u32>(receiverAxial) & 0x7f800000u) == 0x7f800000u) { return 0.0; }
  let referenceDepth = (1.0 - params.x / receiverAxial) / (1.0 - params.x / params.y);
  if (!(depth < referenceDepth - shadow.params.z)) { return 0.0; }
  let blocker = pointShadowDistance(depth, texelRay);
  if (!(blocker > 0.0 && blocker < radius) || (bitcast<u32>(blocker) & 0x7f800000u) == 0x7f800000u) { return 0.0; }
  return blocker;
}
// A point emitter is approximated by a disk perpendicular to each receiver ray, not a spot cone.
fn softPointShadowAt(world: vec3f, n: vec3f) -> f32 {
  let selected = frame.shadowActive.y;
  if (selected == 0u || selected > frame.counts.y || (frame.shadowActive.x & 0x3f00u) != 0x3f00u) { return 1.0; }
  let light = frame.points[selected - 1u];
  if (light.position.w > 0.0 && distance(world, light.position.xyz) >= light.position.w) { return 1.0; }
  let receiver = world + n * frame.shadowLights[${MAX_DIRECTIONAL + MAX_SPOT}].params.x;
  let delta = receiver - light.position.xyz;
  let largest = max(max(abs(delta.x), abs(delta.y)), abs(delta.z));
  if (!(largest > 0.0) || (bitcast<u32>(largest) & 0x7f800000u) == 0x7f800000u) { return 1.0; }
  let exponent = frexp(largest).exp;
  let scaled = ldexp(delta, vec3i(-exponent));
  let scaledLength = length(scaled);
  let radius = ldexp(scaledLength, exponent);
  if (!(radius > 0.0) || (bitcast<u32>(radius) & 0x7f800000u) == 0x7f800000u) { return 1.0; }
  let direction = scaled / scaledLength;
  let axis = select(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(direction.z) < 0.9);
  let tangent = normalize(cross(axis, direction));
  let across = cross(direction, tangent);
  let angle = fract(sin(dot(fract(world), vec3f(12.9898, 78.233, 37.719))) * 43758.5453) * 6.2831853;
  let rot = mat2x2f(cos(angle), sin(angle), -sin(angle), cos(angle));
  let params = frame.pointShadowParams;
  let texel = frame.shadowLights[${MAX_DIRECTIONAL + MAX_SPOT}].params.y;
  // Bound blocker search by resolution too, and include the centre so a thin umbra cannot fall between all taps.
  let search = min(0.25, max(4.0 * texel, min(48.0 * texel, pointShadowAngle(params.z, params.x, radius))));
  var mean = 0.0;
  var count = 0.0;
  for (var i = 0; i < 16; i++) {
    let sample = select(vec2f(0.0), rot * (DISC[i] / max(length(DISC[i]), 1.0)), i > 0);
    let ray = direction + (tangent * sample.x + across * sample.y) * search;
    let blocker = pointShadowBlocker(ray, radius, light.position.xyz);
    if (blocker > 0.0) { count += 1.0; mean += (blocker - mean) / count; }
  }
  if (count == 0.0) { return 1.0; }
  let filterRadius = pointShadowAngle(params.z, mean, radius);
  var lit = 0.0;
  for (var i = 0; i < 16; i++) {
    let sample = rot * (DISC[i] / max(length(DISC[i]), 1.0));
    let ray = direction + (tangent * sample.x + across * sample.y) * filterRadius;
    lit += select(1.0, 0.0, pointShadowBlocker(ray, radius, light.position.xyz) > 0.0);
  }
  return lit / 16.0;
}
fn pointShadowLit(world: vec3f, n: vec3f) -> f32 {
  if (frame.pointShadowParams.z > 0.0) { return softPointShadowAt(world, n); }
  return pointShadowAt(world, n);
}
fn schlick(f0: vec3f, voh: f32) -> vec3f { return f0 + (vec3f(1.0) - f0) * pow(1.0 - voh, 5.0); }

// Tangent-space normals from the geometry's UVs, including mirrored UVs and a non-uniform model transform.
// Called before any discard. The first branch reads only a uniform; all derivatives and sampling precede per-pixel branches.
fn mappedNormal(in: VOut, n: vec3f) -> vec3f {
  if ((pbrMaps.flags & 1u) == 0u || all(pbrMaps.normalScale == vec2f(0.0))) { return n; }
  let qx = dpdx(in.world); let qy = dpdy(in.world);
  let ux = dpdx(in.uv); let uy = dpdy(in.uv);
  var encoded = textureSample(pbrNormalMap, pbrNormalSampler, in.uv).xyz * 2.0 - 1.0;
  encoded = vec3f(encoded.xy * pbrMaps.normalScale, encoded.z);
  let encodedMagnitude = max(max(abs(encoded.x), abs(encoded.y)), abs(encoded.z));
  if (!(encodedMagnitude > 0.0)) { return n; }
  // A common binary exponent avoids a huge divisor whose reciprocal can flush to zero on the GPU.
  let exponent = frexp(encodedMagnitude).exp;
  encoded = ldexp(encoded, vec3i(-exponent));
  let det = ux.x * uy.y - ux.y * uy.x;
  if (!(abs(det) > 1e-20 && abs(det) < 1e20)) { return n; }
  let rawT = (qx * uy.y - qy * ux.y) / det;
  let rawB = (qy * ux.x - qx * uy.x) / det;
  let tangent = rawT - n * dot(n, rawT);
  let tangentLength = dot(tangent, tangent);
  if (!(tangentLength > 1e-12 && tangentLength < 1e30)) { return n; }
  let t = tangent * inverseSqrt(tangentLength);
  let across = cross(n, t);
  let handed = dot(across, rawB);
  if (!(abs(handed) > 1e-20 && abs(handed) < 1e30)) { return n; }
  let b = across * select(-1.0, 1.0, handed > 0.0);
  let result = t * encoded.x + b * encoded.y + n * encoded.z;
  let resultLength = dot(result, result);
  if (!(resultLength > 1e-12 && resultLength < 1e30)) { return n; }
  return result * inverseSqrt(resultLength);
}

// Analytically integrated 50% square-wave antiderivative for band-limited CAD Zebra stripes.
fn zebraIntegral(x: f32) -> f32 {
  return 0.5 * floor(x) + min(fract(x), 0.5);
}
// CAD Zebra Stripes / Reflection Lines in camera view space (G0/G1/G2 surface continuity inspection).
// Must be called in uniform control flow (before any non-uniform discard) so fwidth() is WGSL-valid.
fn zebraShade(world: vec3f, n: vec3f) -> vec3f {
  let fwd = normalize(frame.forward.xyz);
  let rawRight = cross(fwd, frame.up.xyz);
  let fallbackUp = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(fwd.x) > 0.9);
  let camRight = normalize(select(cross(fwd, fallbackUp), rawRight, dot(rawRight, rawRight) > 1e-8));
  let camUp = cross(camRight, fwd);
  let v = select(-fwd, normalize(frame.eye.xyz - world), frame.eye.w > 0.5);
  let rWorld = normalize(reflect(-v, n));
  let rView = vec3f(dot(rWorld, camRight), dot(rWorld, camUp), dot(rWorld, -fwd));
  let axis = (frame.shadowActive.z >> 8u) & 0xffu;
  var coord: f32;
  if (axis == 1u) {
    coord = atan2(rView.x, length(vec2f(rView.y, rView.z))) / PI + 0.5;
  } else if (axis == 2u) {
    let diag = (rView.x + rView.y) * 0.70710678;
    let perp = (rView.x - rView.y) * 0.70710678;
    coord = atan2(diag, length(vec2f(perp, rView.z))) / PI + 0.5;
  } else {
    coord = atan2(rView.y, length(vec2f(rView.x, rView.z))) / PI + 0.5;
  }
  let packed = frame.shadowActive.w;
  let stripeCount = max(f32(packed & 0xffffu) / 256.0, 1.0);
  let contrast = f32((packed >> 16u) & 0xffffu) / 65535.0;
  let phase = coord * stripeCount;
  let fw = max(fwidth(phase) * 1.25, 0.015);
  let stripe = clamp((zebraIntegral(phase + 0.5 * fw) - zebraIntegral(phase - 0.5 * fw)) / fw, 0.0, 1.0);
  let s = mix(0.5 * (1.0 - contrast), 0.5 * (1.0 + contrast), stripe);
  let lin = pow(clamp(s, 0.0, 1.0), 2.2);
  return vec3f(lin);
}

// CAD Mold Draft-Angle Analysis (positive draft = green, insufficient/vertical = amber, undercut = red).
// Must be called in uniform control flow before any discard so fwidth() is WGSL-valid.
fn draftShade(world: vec3f, n: vec3f) -> vec3f {
  let pullCode = (frame.shadowActive.z >> 8u) & 0xffu;
  var pull = vec3f(0.0, 0.0, 1.0);
  if (pullCode == 1u) { pull = vec3f(0.0, 0.0, -1.0); }
  else if (pullCode == 2u) { pull = vec3f(1.0, 0.0, 0.0); }
  else if (pullCode == 3u) { pull = vec3f(-1.0, 0.0, 0.0); }
  else if (pullCode == 4u) { pull = vec3f(0.0, 1.0, 0.0); }
  else if (pullCode == 5u) { pull = vec3f(0.0, -1.0, 0.0); }
  let sinThresh = max(f32(frame.shadowActive.w & 0xffffu) / 65535.0, 1e-4);
  let d = dot(n, pull);
  let aa = max(fwidth(d) * 1.25, 0.004);
  let posW = smoothstep(sinThresh - aa, sinThresh + aa, d);
  let negW = 1.0 - smoothstep(-sinThresh - aa, -sinThresh + aa, d);
  let colPos = vec3f(0.06, 0.56, 0.20);
  let colWarn = vec3f(0.88, 0.54, 0.03);
  let colNeg = vec3f(0.76, 0.06, 0.06);
  let base = mix(mix(colWarn, colPos, posW), colNeg, negW);
  let v = select(-normalize(frame.forward.xyz), normalize(frame.eye.xyz - world), frame.eye.w > 0.5);
  let form = 0.52 + 0.48 * abs(dot(n, v));
  return base * form;
}

// CAD Surface Principal Curvature Heatmap via screen-space Weingarten shape operator S = N * J^-1 (#2872).
// Metrics packed in (shadowActive.z >> 8u): 0=Mean |H|, 1=Signed Gaussian K (blue saddle / green developable / red dome),
// 2=Max |k1|, 3=Min |k2|. Must be called in uniform control flow before any discard so dpdx()/dpdy() are WGSL-valid.
fn curvatureShade(world: vec3f, n: vec3f) -> vec3f {
  let px = dpdx(world);
  let py = dpdy(world);
  let nx = dpdx(n);
  let ny = dpdy(n);
  let metricCode = (frame.shadowActive.z >> 8u) & 0xffu;
  let scale = max(f32(frame.shadowActive.w & 0xffffu) / 256.0, 1e-4);

  let tpx = px - n * dot(px, n);
  let tpy = py - n * dot(py, n);
  let lenX = length(tpx);
  let lenY = length(tpy);
  let fallbackT1 = normalize(cross(n, select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(n.z) > 0.9)));
  let t1 = select(select(fallbackT1, tpy / max(lenY, 1e-6), lenY > 1e-6), tpx / max(lenX, 1e-6), lenX > 1e-6);
  let t2 = cross(n, t1);

  let j00 = dot(tpx, t1);
  let j01 = dot(tpy, t1);
  let j10 = dot(tpx, t2);
  let j11 = dot(tpy, t2);
  let detJ = j00 * j11 - j01 * j10;

  var t = 0.0;
  if (abs(detJ) > 1e-10) {
    let invDet = 1.0 / detJ;
    let n00 = dot(nx, t1);
    let n01 = dot(ny, t1);
    let n10 = dot(nx, t2);
    let n11 = dot(ny, t2);
    let s00 = (n00 * j11 - n01 * j10) * invDet;
    let s01 = (-n00 * j01 + n01 * j00) * invDet;
    let s10 = (n10 * j11 - n11 * j10) * invDet;
    let s11 = (-n10 * j01 + n11 * j00) * invDet;
    let sOff = 0.5 * (s01 + s10);
    let meanH = 0.5 * (s00 + s11);
    let gaussK = s00 * s11 - sOff * sOff;
    let disc = sqrt(max(0.0, meanH * meanH - gaussK));
    let k1 = meanH + disc;
    let k2 = meanH - disc;
    if (metricCode == 1u) {
      t = clamp(0.5 + 0.5 * (gaussK / max(scale * scale, 1e-6)), 0.0, 1.0);
    } else if (metricCode == 2u) {
      t = clamp(max(abs(k1), abs(k2)) / scale, 0.0, 1.0);
    } else if (metricCode == 3u) {
      t = clamp(min(abs(k1), abs(k2)) / scale, 0.0, 1.0);
    } else {
      t = clamp(abs(meanH) / scale, 0.0, 1.0);
    }
  } else if (metricCode == 1u) {
    t = 0.5;
  } else {
    let dn = length(nx) + length(ny);
    let dp = max(length(px) + length(py), 1e-6);
    t = clamp((dn / dp) / scale, 0.0, 1.0);
  }

  let c0 = vec3f(0.04, 0.14, 0.62);
  let c1 = vec3f(0.03, 0.54, 0.68);
  let c2 = vec3f(0.09, 0.66, 0.22);
  let c3 = vec3f(0.92, 0.72, 0.05);
  let c4 = vec3f(0.86, 0.08, 0.06);
  var base: vec3f;
  if (t < 0.25) { base = mix(c0, c1, t * 4.0); }
  else if (t < 0.5) { base = mix(c1, c2, (t - 0.25) * 4.0); }
  else if (t < 0.75) { base = mix(c2, c3, (t - 0.5) * 4.0); }
  else { base = mix(c3, c4, (t - 0.75) * 4.0); }
  let v = select(-normalize(frame.forward.xyz), normalize(frame.eye.xyz - world), frame.eye.w > 0.5);
  let form = 0.62 + 0.38 * abs(dot(n, v));
  return base * form;
}

fn litColor(in: VOut, front: bool) -> vec4f {
  let texel = textureSample(map, mapSampler, in.uv);
  let alpha = in.color.a * texel.a;
  var n = normalize(in.normal);
  if (!front) { n = -n; }
  n = mappedNormal(in, n);
  // Zero-overhead uniform branch: when surface analysis is off (0), standard PBR runs unchanged.
  let analysisMode = frame.shadowActive.z & 0xffu;
  if (analysisMode != 0u) {
    var analyzed = vec3f(0.0);
    if (analysisMode == 1u) { analyzed = zebraShade(in.world, n); }
    else if (analysisMode == 2u) { analyzed = draftShade(in.world, n); }
    else if (analysisMode == 3u) { analyzed = curvatureShade(in.world, n); }
    if (clippedAway(in.world)) { discard; }
    if (object.pick.w > 0u && alpha < f32(object.pick.w) / 1000.0) { discard; }
    return vec4f(analyzed * alpha, alpha);
  }
  var roughness = object.params.y;
  var metallic = object.params.x;
  if ((pbrMaps.flags & 2u) != 0u) { roughness *= textureSample(pbrRoughnessMap, pbrRoughnessSampler, in.uv).g; }
  if ((pbrMaps.flags & 4u) != 0u) { metallic *= textureSample(pbrMetallicMap, pbrMetallicSampler, in.uv).b; }
  // (G15a: the point in the mesh's own frame and its area-equivalent isotropic pixel footprint sqrt(|dpdx x dpdy|) = sqrt(sigmaMin * sigmaMax), preserving grain on oblique faces without grazing sparkle.)
  let local = meshPoint(in.world);
  let dpx = dpdx(local);
  let dpy = dpdy(local);
  let areaFp = sqrt(length(cross(dpx, dpy)));
  let footprint = select(max(length(dpx), length(dpy)), areaFp, areaFp > 1e-9);
  let maxFp = max(length(dpx), length(dpy));
  if (clippedAway(in.world)) { discard; }
  // Alpha cutout (pick.w: the cutoff × 1000; 0 off).
  if (object.pick.w > 0u && alpha < f32(object.pick.w) / 1000.0) { discard; }
  // Ghost isolate silhouette override (pick.z bit 2): soft translucent Fresnel rim shell.
  if ((object.pick.z & 4u) != 0u) {
    let vGhost = select(-frame.forward.xyz, normalize(frame.eye.xyz - in.world), frame.eye.w > 0.5);
    let rimGhost = pow(1.0 - clamp(dot(n, vGhost), 0.0, 1.0), 2.2);
    let gCol = mix(vec3f(0.76, 0.80, 0.86), vec3f(0.97, 0.98, 1.0), rimGhost);
    let gAlpha = clamp(alpha * (0.45 + 1.45 * rimGhost), 0.0, 0.82) * select(0.35, 1.0, front);
    return vec4f(gCol * gAlpha, gAlpha);
  }
  let base = in.color.rgb * texel.rgb * shaderColor(in.uv, in.world, n);
  var layer = plainLayer(n, roughness);
  // Concentric turned grooves (kind 4u) use max screen derivative so oblique radial rings never alias in 1-spp RT (#6054).
  let finishFp = select(footprint, maxFp, u32(object.finish.x + 0.5) == 4u);
  if (object.finish.x > 0.5 || object.finish.w > 0.0 || object.finishOrigin.w > 0.0) { layer = finishLayer(local, n, roughness, finishFp); }
  // On the interior back face of a transparent volume, suppress clearcoat glare so dark tinted glass does not double-reflect the sky.
  if (alpha < 0.999 && !front) { layer.coat = 0.0; }
  let trans = clamp(object.meshOrigin.w, 0.0, 1.0) * (1.0 - metallic);
  if (trans > 0.3 && metallic < 0.5) {
    let vGlass = select(-frame.forward.xyz, normalize(frame.eye.xyz - in.world), frame.eye.w > 0.5);
    let cn = layer.coatN;
    let frost = smoothstep(0.08, 0.55, roughness) * trans;
    if (!front) {
      let backAlpha = clamp((1.0 - trans) * 0.25 + frost * 0.30 + 0.015, 0.015, 0.48);
      return vec4f(base * (0.15 + frost * 0.24) * backAlpha, backAlpha);
    }
    let novGlass = clamp(dot(cn, vGlass), 0.0, 1.0);
    let rawF = 0.04 + 0.96 * pow(1.0 - novGlass, 5.0);
    let arScale = 1.0 - 0.80 * clamp(layer.film, 0.0, 1.0);
    let glassF = clamp(rawF * arScale, 0.006, 0.85);
    var glassRefl = vec3f(glassF);
    if (layer.film > 0.0) {
      let airyR = thinFilmAiry(novGlass, layer.film, 1.52);
      let airyPeak = max(max(airyR.r, airyR.g), max(airyR.b, 1e-4));
      let airyNorm = clamp(airyR / airyPeak, vec3f(0.30), vec3f(1.0));
      let arTint = mix(vec3f(0.78, 0.88, 1.0), airyNorm, smoothstep(0.48, 0.80, clamp(layer.film, 0.0, 1.0)));
      let filmChroma = smoothstep(0.48, 0.82, clamp(layer.film, 0.0, 1.0));
      glassRefl = mix(vec3f(glassF) * arTint, airyR, filmChroma);
    }
    let glassEffF = max(max(glassRefl.r, glassRefl.g), glassRefl.b);
    let glassAlpha = clamp(mix(0.025, 0.44, glassF) + (1.0 - trans) * 0.30 + max(0.0, glassEffF - glassF) * 0.45 + frost * 0.54, 0.02, 0.82);
    let reflDir = reflect(-vGlass, cn);
    var crGlass = mix(frame.ground.rgb * frame.ground.w, frame.sky.rgb * frame.sky.w, smoothstep(-0.3, 0.3, dot(reflDir, frame.up.xyz)));
    if (productStyle()) {
      crGlass = productStudioEnv(reflDir, roughness);
      // Warm-studio RT lifts softboxes ~3x for opaque metals; keep clear AR crystals physically restrained so dark dials keep deep chroma (#6054).
      if (warmStudioStyle()) { crGlass *= mix(0.24, 1.0, frost); }
    }
    else if (frame.up.w > 0.0) { crGlass = envReflect(reflDir, roughness) * frame.up.w; }
    var frostScatter = vec3f(0.0);
    if (frost > 1e-4) {
      // Milky frosted acrylic / etched glass subsurface scattering in RT matching PT volume shading (#6022).
      var envDiff = mix(frame.ground.rgb * frame.ground.w, frame.sky.rgb * frame.sky.w, clamp(dot(cn, frame.up.xyz) * 0.5 + 0.5, 0.0, 1.0));
      if (productStyle()) { envDiff = productStudioEnv(cn, 0.88) * 0.40; }
      else if (frame.up.w > 0.0) { envDiff = envReflect(cn, 0.88) * frame.up.w * 0.38; }
      var directDiff = vec3f(0.0);
      for (var li = 0u; li < frame.counts.x; li++) {
        let lg = frame.dirs[li];
        let ld = normalize(-lg.direction.xyz);
        let wrapNol = clamp((dot(cn, ld) + 0.25) / 1.25, 0.0, 1.0);
        directDiff += lg.color.rgb * lg.color.w * wrapNol * 0.28;
      }
      // Directional frosted-glass tonal attenuation so top/side frosted walls read with crisp 3D volume on light backdrops.
      let sideTint = mix(vec3f(0.28, 0.30, 0.34), vec3f(0.54, 0.56, 0.59), clamp(dot(cn, frame.up.xyz) * 0.5 + 0.5, 0.0, 1.0));
      frostScatter = (envDiff + directDiff + sideTint * 0.36) * frost * 0.82;
    }
    let tintCol = base * ((1.0 - trans) * 0.35 + frostScatter);
    return vec4f(tintCol * glassAlpha + crGlass * glassRefl, glassAlpha);
  }
  var c = shadeLayered(in.world, base * layer.albedoScale, metallic, object.params.z, (object.pick.z & 1u) == 1u, layer);
  let effAlpha = alpha;
  if (productStyle() && effAlpha < 0.999 && front && metallic < 0.5 && layer.coat > 0.0) {
    // Keep Fresnel studio softbox streaks gleaming on clearcoated translucent materials at low body opacity.
    let vGlass = select(-frame.forward.xyz, normalize(frame.eye.xyz - in.world), frame.eye.w > 0.5);
    let cn = layer.coatN;
    let crGlass = productStudioEnv(reflect(-vGlass, cn), layer.coatRough);
    let fcGlass = (0.04 + 0.96 * pow(1.0 - clamp(dot(cn, vGlass), 0.0, 1.0), 5.0)) * layer.coat;
    return vec4f(c * effAlpha + crGlass * fcGlass * (1.0 - effAlpha), effAlpha);
  }
  if (effAlpha < 0.999 && !front && metallic < 0.5) { c *= 0.45; }
  return vec4f(c * effAlpha, effAlpha);
}

// ---- G15a: surface finishes, a clear coat, an oil film ----------------------------------------------------------------
/** What a point's shading takes beyond its colour: its (finished) normal and roughness, the direction its marks run and how
 *  much they stretch the highlights (0 none), the clear coat (amount, roughness, over the unfinished normal) and the film. */
` + rasterMaterialLayerWGSL + productStudioWGSL + /* wgsl */ `
@fragment fn fsLit(in: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f { return litColor(in, front); }
// Order-independent transparency (G11, weighted blended): the premultiplied colour weighted by nearness into the
// accumulation, its alpha into the revealage (what of the background still shows), summed in any order. The weight
// falls with the view depth over the scene's size (frame.viewport.w), so a nearer layer counts for more.
struct Oit { @location(0) accum: vec4f, @location(1) reveal: f32 }
fn oitOf(c: vec4f, world: vec3f) -> Oit {
  let d = max(dot(world - frame.eye.xyz, frame.forward.xyz), 0.0) / max(frame.viewport.w, 1e-6);
  let w = clamp(1.0 / (1e-3 + pow(d * 0.85, 4.0)), 1e-2, 3e3);
  var o: Oit;
  o.accum = c * w;
  o.reveal = c.a;
  return o;
}
@fragment fn fsLitOit(in: VOut, @builtin(front_facing) front: bool) -> Oit { return oitOf(litColor(in, front), in.world); }

/** Lit colour of a point: ambient (hemisphere or environment map), its reflection, emission, and every light. */
fn shade(world: vec3f, n: vec3f, base: vec3f, metallicIn: f32, roughIn: f32, emissive: f32, receive: bool) -> vec3f {
  return shadeLayered(world, base, metallicIn, emissive, receive, plainLayer(n, roughIn));
}
fn shadeLayered(world: vec3f, base: vec3f, metallicIn: f32, emissive: f32, receive: bool, layer: Layer) -> vec3f {
  let n = layer.n;
  // Perspective: toward the eye; orthographic: against the view direction.
  let v = select(-frame.forward.xyz, normalize(frame.eye.xyz - world), frame.eye.w > 0.5);
  let metallic = clamp(metallicIn, 0.0, 1.0);
  let rough = clamp(layer.rough, 0.04, 1.0);
  let a = rough * rough;
  let hemi = dot(n, frame.up.xyz) * 0.5 + 0.5;
  var ambient = mix(frame.ground.rgb * frame.ground.w, frame.sky.rgb * frame.sky.w, hemi);
  // An environment map (up.w its intensity) lights instead: its most blurred level round the normal.
  if (productStyle()) {
    ambient = productStudioIrradiance(n);
  } else if (frame.up.w > 0.0) {
    ambient = envDiffuse(n) * frame.up.w;
  }
  // Ambient: diffuse from the hemisphere around the normal, and its reflection around the mirrored view
  // direction (blurred toward the diffuse one with roughness), weighted by Fresnel. Metals get their
  // colour from the reflection only.
  let nov = max(dot(n, v), 0.0);
  let tint = select(vec3f(1.0), filmTint(nov, layer.film, world), layer.film > 0.0);
  let f0 = mix(vec3f(0.04), base, metallic) * tint;
  // (Anisotropic marks bend the reflection across them, as their highlight stretches — G15a.)
  var rn = n;
  if (layer.aniso > 0.0) {
    let b = cross(n, layer.along);
    let bent = cross(cross(b, v), b);
    if (dot(bent, bent) > 1e-8) { rn = normalize(mix(n, normalize(bent), layer.aniso * clamp(4.0 * rough, 0.0, 1.0) * 0.6)); }
  }
  let mirrored = reflect(-v, rn);
  let skyward = smoothstep(-0.3, 0.3, dot(mirrored, frame.up.xyz));
  var reflected = mix(mix(frame.ground.rgb * frame.ground.w, frame.sky.rgb * frame.sky.w, skyward), ambient, rough);
  var fresnel = f0 + (max(vec3f(1.0 - rough), f0) - f0) * pow(1.0 - nov, 5.0);
  if (productStyle()) {
    reflected = productStudioEnv(mirrored, rough);
    let ab = brdfScaleBias(nov, rough);
    fresnel = f0 * ab.x + ab.y;
  } else if (frame.up.w > 0.0) {
    // (G15b, under an environment: its reflection prefiltered for this roughness, weighted by the split sum's table.)
    reflected = envReflect(mirrored, rough) * frame.up.w;
    let ab = brdfScaleBias(nov, rough);
    fresnel = f0 * ab.x + ab.y;
  }
  // Avoid double-stacking dielectric sky reflection underneath an active clear coat so dark clearcoated paints/glass keep deep richness.
  let baseReflectScale = 1.0 - layer.coat * (1.0 - metallic) * 0.75;
  let emRgb = clamp(max(object.emissive.rgb, vec3f(0.0)), vec3f(0.0), vec3f(64.0));
  let emContrib = select(emissive * base, emRgb, emissive > 0.0 && object.emissive.w > 0.0 && any(emRgb > vec3f(0.0)));
  var c = ambient * base * (1.0 - metallic) + reflected * fresnel * baseReflectScale + emContrib;
  if (layer.coat > 0.0) {
    // (The coat's own reflection, sharp, on the surface's unfinished normal; it takes its share from what lies under it.)
    let cn = layer.coatN;
    let cm = reflect(-v, cn);
    var cr = mix(frame.ground.rgb * frame.ground.w, frame.sky.rgb * frame.sky.w, smoothstep(-0.3, 0.3, dot(cm, frame.up.xyz)));
    if (productStyle()) { cr = productStudioEnv(cm, layer.coatRough); }
    else if (frame.up.w > 0.0) { cr = envReflect(cm, layer.coatRough) * frame.up.w; }
    let fc = (0.04 + 0.96 * pow(1.0 - max(dot(cn, v), 0.0), 5.0)) * layer.coat;
    c = c * (1.0 - fc) + cr * fc;
  }
  for (var i = 0u; i < frame.counts.x; i++) {
    let d = frame.dirs[i];
    var lit = 1.0;
    if ((frame.shadowActive.x & (1u << i)) != 0u && receive) { lit = shadowAt(world, layer.coatN, i); }
    c += brdfLayered(v, normalize(-d.direction.xyz), base, metallic, a, layer, tint) * d.color.rgb * d.color.w * PI * lit;
  }
  for (var i = 0u; i < frame.counts.y; i++) {
    let p = frame.points[i];
    let to = p.position.xyz - world;
    let dist = length(to);
    var fall = 1.0 / max(dist * dist, 1e-4);
    if (p.position.w > 0.0) { let q = clamp(1.0 - pow(dist / p.position.w, 4.0), 0.0, 1.0); fall *= q * q; }
    var lit = 1.0;
    if (receive && frame.shadowActive.y == i + 1u) { lit = pointShadowLit(world, layer.coatN); }
    c += brdfLayered(v, to / max(dist, 1e-6), base, metallic, a, layer, tint) * p.color.rgb * p.color.w * fall * PI * lit;
  }
  for (var i = 0u; i < frame.counts.z; i++) {
    let s = frame.spots[i];
    let to = s.position.xyz - world;
    let dist = length(to);
    let l = to / max(dist, 1e-6);
    let cone = smoothstep(s.cone.y, s.cone.x, dot(-l, normalize(s.direction.xyz)));
    var fall = cone / max(dist * dist, 1e-4);
    if (s.position.w > 0.0) { let q = clamp(1.0 - pow(dist / s.position.w, 4.0), 0.0, 1.0); fall *= q * q; }
    let shadowSlot = ${MAX_DIRECTIONAL}u + i;
    var lit = 1.0;
    if ((frame.shadowActive.x & (1u << shadowSlot)) != 0u && receive) { lit = shadowAt(world, layer.coatN, shadowSlot); }
    c += brdfLayered(v, l, base, metallic, a, layer, tint) * s.color.rgb * s.color.w * fall * PI * lit;
  }
  return c;
}

// The clip plane's cap (G2): a kept back face seen through the cut, drawn where the eye's ray crosses the plane, in the
// cap colour, lit as a face on the plane facing the cut-away side (the mesh's metal and roughness; flat when unlit).
struct CapOut { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 }
/**
 * The direction across a cap's hatch lines (G19.3) on a plane of normal n0, its lines at (c, s) = (cos, sin) of their
 * angle from the plane's u axis toward its v: the normal turned so its largest component is positive (a plane and its
 * flip hatch alike); u the next world axis after that component's (x → y → z → x) into the plane, v = n × u. (As
 * capHatchAxes in geometry.ts.)
 */
fn hatchAcross(n0: vec3f, c: f32, s: f32) -> vec3f {
  let m = abs(n0);
  var k = 2u;
  if (m.x >= m.y && m.x >= m.z) { k = 0u; } else if (m.y >= m.z) { k = 1u; }
  let n = select(n0, -n0, n0[k] < 0.0);
  var a = vec3f(0.0); a[(k + 1u) % 3u] = 1.0;
  let u = normalize(a - n * dot(n, a));
  let v = cross(n, u);
  return c * v - s * u;
}
/** A cap's colour (lit, hatched; rgb) and its depth (w) at a back face's fragment — discarded where it is no cap. */
fn capShade(in: VOut, sample: u32) -> vec4f {
  let q = capPoint(in.world);
  // (The hatch's coordinates and derivatives per pixel — across primary and orthogonal ISO 128 axes, so lines stay
  // 1 CSS pixel wide and band-limited without moiré at any zoom — computed before any fragment is discarded.)
  let planeN = frame.clips[u32(max(q.w - 0.5, 0.0))].xyz;
  let across = hatchAcross(planeN, object.hatch.x, object.hatch.y);
  let along = cross(normalize(planeN), across);
  let spacing = max(object.hatch.z, 1e-12);
  let h = dot(q.xyz, across) / spacing;
  let hw = length(vec2f(dpdx(h), dpdy(h)));
  let h2 = dot(q.xyz, along) / spacing;
  let hw2 = length(vec2f(dpdx(h2), dpdy(h2)));
  if (!${capSamples ? 'capFirstSample(in.clip, in.key, sample)' : 'capFirst(in.clip)'}) { discard; }
  let z = capDepth(q);
  if (z < 0.0) { discard; }
  let n = -normalize(capPlane(q).xyz);
  let base = select(frame.clipColor.rgb, object.cap.rgb * object.color.rgb, object.cap.w > 0.5);
  var c = base;
  if (object.params.w < 0.5) { c = shade(q.xyz, n, base, object.params.x, object.params.y, 0.0, (object.pick.z & 1u) == 1u); }
  // (ISO 128 per-part cap hatching: 1=single, 2=cross, 3=double; 1 CSS px antialiased with Nyquist anti-moiré fade.)
  if (object.hatch.w > 0.5) {
    let linePx = frame.viewport.z;
    let d1 = abs(fract(h + 0.5) - 0.5) / max(hw, 1e-12);
    let raw1 = clamp(0.5 * linePx + 0.5 - d1, 0.0, 1.0);
    let avg1 = clamp(linePx * hw, 0.0, 0.55);
    let fade1 = 1.0 - smoothstep(0.28, 0.55, hw);
    var cov = mix(avg1, raw1, fade1);
    if (object.hatch.w > 2.5) {
      let dPair = abs(fract(h + 0.78) - 0.5) / max(hw, 1e-12);
      let rawPair = clamp(0.5 * linePx + 0.5 - dPair, 0.0, 1.0);
      let avgPair = clamp(2.0 * linePx * hw, 0.0, 0.65);
      let fadePair = 1.0 - smoothstep(0.20, 0.42, hw);
      cov = mix(avgPair, max(raw1, rawPair), fadePair);
    } else if (object.hatch.w > 1.5) {
      let d2 = abs(fract(h2 + 0.5) - 0.5) / max(hw2, 1e-12);
      let raw2 = clamp(0.5 * linePx + 0.5 - d2, 0.0, 1.0);
      let avg2 = clamp(linePx * hw2, 0.0, 0.55);
      let fade2 = 1.0 - smoothstep(0.28, 0.55, hw2);
      let cov2 = mix(avg2, raw2, fade2);
      cov = 1.0 - (1.0 - cov) * (1.0 - cov2);
    }
    c = c * (1.0 - 0.55 * cov);
  }
  // Colored cut-edge contour outline along outer & inner cap boundaries (zero triangulation seams).
  if (frame.clipOutline.w > 0.0) {
    let stepPx = max(1, i32(round(frame.clipOutline.w)));
    let px = vec2i(in.clip.xy);
    let dim = vec2i(textureDimensions(${capSamples ? 'capFrontSamples' : 'capFront'}));
    var isEdge = false;
    let offs = array<vec2i, 8>(
      vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1),
      vec2i(1, 1), vec2i(-1, 1), vec2i(1, -1), vec2i(-1, -1)
    );
    for (var k = 0; k < 8; k++) {
      let np = clamp(px + offs[k] * stepPx, vec2i(0), dim - vec2i(1));
      ${capSamples
        ? 'if (textureLoad(capFrontSamples, np, i32(sample)).x == 0u) { isEdge = true; break; }'
        : 'if (textureLoad(capFront, np, 0).y <= 0.5) { isEdge = true; break; }'}
    }
    if (isEdge) { c = frame.clipOutline.rgb; }
  }
  return vec4f(c, z);
}
@fragment fn fsCap(in: VOut${capSamples ? ', @builtin(sample_index) sample: u32' : ''}) -> CapOut {
  let c = capShade(in, ${capSamples ? 'sample' : '0u'});
  var o: CapOut;
  o.color = vec4f(c.rgb, 1.0);
  o.depth = c.w;
  return o;
}
// A see-through mesh's cap (G19.4, a ghost's): into the order-independent pass at the mesh's opacity, at its depth.
struct CapOit { @location(0) accum: vec4f, @location(1) reveal: f32, @builtin(frag_depth) depth: f32 }
@fragment fn fsCapOit(in: VOut${capSamples ? ', @builtin(sample_index) sample: u32' : ''}) -> CapOit {
  let c = capShade(in, ${capSamples ? 'sample' : '0u'});
  let a = object.color.a;
  let w = oitOf(vec4f(c.rgb * a, a), capPoint(in.world).xyz);
  return CapOit(w.accum, w.reveal, c.w);
}

/**
 * A colour map's colour for a scalar (G6): the map's ramp (group 2's texture, 256 texels, sRGB-decoded) across the range in
 * materialParams.slot[0].xy, in .z bands when ≥ 1; the missing colour (slot 1) for none, the below and above colours
 * (slots 2, 3, w 1 when set) outside the range.
 */
fn mapColor(v: f32) -> vec3f {
  let p = materialParams.slot;
  if (v < -1e37) { return p[1].rgb; }
  if (v < p[0].x && p[2].w > 0.5) { return p[2].rgb; }
  if (v > p[0].y && p[3].w > 0.5) { return p[3].rgb; }
  var t = clamp((v - p[0].x) / max(p[0].y - p[0].x, 1e-30), 0.0, 1.0);
  if (p[0].z >= 1.0) { t = min(floor(t * p[0].z), p[0].z - 1.0) / max(p[0].z - 1.0, 1.0); }
  return textureSampleLevel(map, mapSampler, vec2f(t * (255.0 / 256.0) + 0.5 / 256.0, 0.5), 0.0).rgb;
}
@fragment fn fsMap(in: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  if (clippedAway(in.world)) { discard; }
  var n = normalize(in.normal);
  if (!front) { n = -n; }
  let base = mapColor(in.scalar);
  if (object.params.w > 0.5) { return vec4f(base, 1.0); }
  return vec4f(shade(in.world, n, base, object.params.x, object.params.y, 0.0, (object.pick.z & 1u) == 1u), 1.0);
}

fn unlitColor(in: VOut) -> vec4f {
  let texel = textureSample(map, mapSampler, in.uv);
  let a = in.color.a * texel.a;
  if (clippedAway(in.world)) { discard; }
  if (object.pick.w > 0u && a < f32(object.pick.w) / 1000.0) { discard; }
  return vec4f(in.color.rgb * texel.rgb * shaderColor(in.uv, in.world, normalize(in.normal)) * a, a);
}
@fragment fn fsUnlit(in: VOut) -> @location(0) vec4f { return unlitColor(in); }
@fragment fn fsUnlitOit(in: VOut) -> Oit { return oitOf(unlitColor(in), in.world); }
// A shadow catcher: only the shadow of the casting light, in the material colour, as dark as its opacity.
@fragment fn fsShadow(in: VOut) -> @location(0) vec4f {
  if (clippedAway(in.world)) { discard; }
  var lit = 1.0;
  for (var i = 0u; i < ${MAX_DIRECTIONAL + MAX_SPOT}u; i++) {
    if ((frame.shadowActive.x & (1u << i)) == 0u) { continue; }
    var strength = 1.0;
    if (i >= ${MAX_DIRECTIONAL}u) {
      let s = frame.spots[i - ${MAX_DIRECTIONAL}u];
      let to = s.position.xyz - in.world;
      let dist = length(to);
      if (s.position.w > 0.0 && dist >= s.position.w) { continue; }
      let cone = dot(-to / max(dist, 1e-6), normalize(s.direction.xyz));
      if (cone <= s.cone.y) { continue; }
      strength = smoothstep(s.cone.y, s.cone.x, cone);
    }
    let visibility = shadowAt(in.world, normalize(in.normal), i);
    if (i < ${MAX_DIRECTIONAL}u) { lit = min(lit, visibility); }
    else { lit = min(lit, mix(1.0, visibility, strength)); }
  }
  if (frame.shadowActive.y > 0u) { lit = min(lit, pointShadowLit(in.world, normalize(in.normal))); }
  var edgeFade = 1.0;
  if (productStyle()) {
    edgeFade = smoothstep(0.5, 0.24, length(in.uv - vec2f(0.5)));
  }
  let a = (1.0 - lit) * in.color.a * edgeFade;
  return vec4f(in.color.rgb * a, a);
}
` + (refract ? /* wgsl */ `
struct RefractParams {
  bgTop: vec4f,
  bgBottom: vec4f,
  optics: vec4f,
  boundsMin: vec4f,
  boundsMax: vec4f,
}
@group(3) @binding(0) var refractionTex: texture_2d<f32>;
@group(3) @binding(1) var refractionSampler: sampler;
@group(3) @binding(2) var<uniform> refractParams: RefractParams;

fn srgbToLin3(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

fn sampleRefractionBackdrop(uv: vec2f) -> vec4f {
  let clamped = clamp(uv, vec2f(0.001), vec2f(0.999));
  let s = textureSampleLevel(refractionTex, refractionSampler, clamped, 0.0);
  var bgLin = vec3f(0.0);
  if (refractParams.bgTop.w > 0.5) {
    let bgSrgb = mix(refractParams.bgTop.rgb, refractParams.bgBottom.rgb, clamped.y);
    let bgRaw = srgbToLin3(bgSrgb);
    bgLin = bgRaw / max(refractParams.bgBottom.w, 1e-3);
  }
  let cov = clamp(s.a, 0.0, 1.0);
  return vec4f(s.rgb + bgLin * (1.0 - cov), cov);
}

/**
 * Multi-layer transmissive dielectric fragment shader (#6095):
 * samples the resolved backdrop snapshot from preceding opaque + inner transmissive layers,
 * applies Snell screen-space refraction (with roughness blur for frosted glass), physical
 * Beer-Lambert volumetric absorption matching path-trace.ts, and energy-conserving IOR Fresnel.
 */
@fragment fn fsLitRefract(in: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let analysisMode = frame.shadowActive.z & 0xffu;
  if (analysisMode != 0u) { return litColor(in, front); }
  let texel = textureSample(map, mapSampler, in.uv);
  let alpha = in.color.a * texel.a;
  var n = normalize(in.normal);
  if (!front) { n = -n; }
  n = mappedNormal(in, n);
  var roughness = object.params.y;
  var metallic = object.params.x;
  if ((pbrMaps.flags & 2u) != 0u) { roughness *= textureSample(pbrRoughnessMap, pbrRoughnessSampler, in.uv).g; }
  if ((pbrMaps.flags & 4u) != 0u) { metallic *= textureSample(pbrMetallicMap, pbrMetallicSampler, in.uv).b; }
  let local = meshPoint(in.world);
  let dpx = dpdx(local);
  let dpy = dpdy(local);
  let areaFp = sqrt(length(cross(dpx, dpy)));
  let footprint = select(max(length(dpx), length(dpy)), areaFp, areaFp > 1e-9);
  let maxFp = max(length(dpx), length(dpy));
  if (clippedAway(in.world)) { discard; }
  if (object.pick.w > 0u && alpha < f32(object.pick.w) / 1000.0) { discard; }
  let base = in.color.rgb * texel.rgb * shaderColor(in.uv, in.world, n);
  var layer = plainLayer(n, roughness);
  let finishFp = select(footprint, maxFp, u32(object.finish.x + 0.5) == 4u);
  if (object.finish.x > 0.5 || object.finish.w > 0.0 || object.finishOrigin.w > 0.0) { layer = finishLayer(local, n, roughness, finishFp); }

  let v = select(-frame.forward.xyz, normalize(frame.eye.xyz - in.world), frame.eye.w > 0.5);
  let cn = layer.coatN;
  let nov = clamp(dot(cn, v), 0.0, 1.0);
  let trans = clamp(object.meshOrigin.w, 0.0, 1.0) * (1.0 - metallic);
  let ior = clamp(refractParams.optics.x, 1.0, 2.5);
  let attenDist = max(refractParams.optics.y, 1e-3);
  let frost = smoothstep(0.08, 0.55, roughness) * trans;

  // IOR-based dielectric Fresnel with optional AR thin-film coating.
  let f0Raw = (ior - 1.0) / (ior + 1.0);
  let f0 = max(f0Raw * f0Raw, 0.005);
  let rawF = f0 + (1.0 - f0) * pow(1.0 - nov, 5.0);
  let arScale = 1.0 - 0.80 * clamp(layer.film, 0.0, 1.0);
  let glassF = clamp(rawF * arScale, 0.006, 0.90);
  var glassRefl = vec3f(glassF);
  if (layer.film > 0.0) {
    let airyR = thinFilmAiry(nov, layer.film, ior);
    let airyPeak = max(max(airyR.r, airyR.g), max(airyR.b, 1e-4));
    let airyNorm = clamp(airyR / airyPeak, vec3f(0.30), vec3f(1.0));
    let arTint = mix(vec3f(0.78, 0.88, 1.0), airyNorm, smoothstep(0.48, 0.80, clamp(layer.film, 0.0, 1.0)));
    let filmChroma = smoothstep(0.48, 0.82, clamp(layer.film, 0.0, 1.0));
    glassRefl = mix(vec3f(glassF) * arTint, airyR, filmChroma);
  }
  glassRefl = clamp(glassRefl, vec3f(0.0), vec3f(0.92));

  // Snell refraction ray & slab ray-exit path length through this mesh's world AABB.
  let eta = 1.0 / ior;
  var rDir = refract(-v, cn, eta);
  if (dot(rDir, rDir) < 1e-6) { rDir = -v; } else { rDir = normalize(rDir); }
  let invD = vec3f(
    select(1e6, 1.0 / rDir.x, abs(rDir.x) > 1e-6),
    select(1e6, 1.0 / rDir.y, abs(rDir.y) > 1e-6),
    select(1e6, 1.0 / rDir.z, abs(rDir.z) > 1e-6),
  );
  let t0v = (refractParams.boundsMin.xyz - in.world) * invD;
  let t1v = (refractParams.boundsMax.xyz - in.world) * invD;
  let tFarV = max(t0v, t1v);
  let rawExit = max(0.0, min(tFarV.x, min(tFarV.y, tFarV.z)));
  let bExtent = refractParams.boundsMax.xyz - refractParams.boundsMin.xyz;
  let minDim = max(min(bExtent.x, min(bExtent.y, bExtent.z)), 1e-3);
  let solidPath = clamp(rawExit * mix(0.45, 0.85, nov), minDim * 0.14, max(minDim * 2.4, attenDist * 2.8));
  // Thin-walled optical shells (transmission > 0.92) attenuate across wall thickness rather than full bounding cavity.
  let effPath = solidPath * mix(1.0, 0.30, smoothstep(0.90, 0.98, trans));

  // Beer-Lambert volumetric absorption matching path-trace.ts: sigmaA = -log(base), T = exp(-sigmaA * L / attenDist).
  let sigmaA = -log(clamp(base, vec3f(0.01), vec3f(0.999)));
  let beer = exp(-sigmaA * (effPath / attenDist));

  // Screen-space refracted UV with roughness-driven 5-tap frosted blur.
  let screenUv = in.clip.xy / max(frame.viewport.xy, vec2f(1.0));
  let refrClip = frame.viewProj * vec4f(in.world + rDir * min(effPath * 0.16, attenDist * 0.40), 1.0);
  var refrUv = screenUv;
  if (refrClip.w > 1e-5) {
    let cand = vec2f(refrClip.x / refrClip.w * 0.5 + 0.5, 0.5 - refrClip.y / refrClip.w * 0.5);
    let delta = cand - screenUv;
    let dLen = length(delta);
    let maxDelta = 0.032 * clamp((ior - 1.0) * 2.0, 0.0, 1.5);
    refrUv = clamp(screenUv + delta * select(1.0, maxDelta / dLen, dLen > maxDelta), vec2f(0.001), vec2f(0.999));
  }
  var bgSample = sampleRefractionBackdrop(refrUv);
  if (frost > 1e-4) {
    let blurR = frost * 0.012;
    let b1 = sampleRefractionBackdrop(refrUv + vec2f(blurR, 0.0));
    let b2 = sampleRefractionBackdrop(refrUv + vec2f(-blurR, 0.0));
    let b3 = sampleRefractionBackdrop(refrUv + vec2f(0.0, blurR));
    let b4 = sampleRefractionBackdrop(refrUv + vec2f(0.0, -blurR));
    bgSample = bgSample * 0.36 + (b1 + b2 + b3 + b4) * 0.16;
  }

  // Studio environment reflection & refracted internal light.
  let reflDir = reflect(-v, cn);
  var crGlass = mix(frame.ground.rgb * frame.ground.w, frame.sky.rgb * frame.sky.w, smoothstep(-0.3, 0.3, dot(reflDir, frame.up.xyz)));
  var envRefr = mix(frame.ground.rgb * frame.ground.w, frame.sky.rgb * frame.sky.w, smoothstep(-0.3, 0.3, dot(rDir, frame.up.xyz)));
  if (productStyle()) {
    crGlass = productStudioEnv(reflDir, roughness);
    envRefr = productStudioEnv(rDir, max(roughness, 0.12));
    if (warmStudioStyle()) {
      // Keep AR-coated crystals restrained (#6054) while letting uncoated glass vessels show crisp specular softboxes.
      let reflScale = select(mix(0.62, 1.0, frost), mix(0.24, 1.0, frost), layer.film > 0.01);
      crGlass *= reflScale;
      envRefr *= 0.68;
    } else {
      envRefr *= 0.68;
    }
  } else if (frame.up.w > 0.0) {
    crGlass = envReflect(reflDir, roughness) * frame.up.w;
    envRefr = envReflect(rDir, max(roughness, 0.12)) * frame.up.w * 0.65;
  }

  // Curved-wall refraction & bulk internal light transmission for colored liquids over dark opaque bases.
  var backdropRgb = bgSample.rgb;
  let absorptionStrength = 1.0 - min(beer.r, min(beer.g, beer.b));
  let isOuterLayer = refractParams.optics.w > 0.5;
  if (bgSample.a > 0.5 && !isOuterLayer) {
    let curvedSide = pow(1.0 - nov, 1.25);
    let internalLift = clamp(curvedSide * 0.50 * absorptionStrength + (1.0 - trans) * absorptionStrength * 1.15, 0.0, 0.62);
    backdropRgb = mix(backdropRgb, max(backdropRgb, envRefr), internalLift);
  }

  // Subtle direct light transmittance & frosted volume scattering.
  var frostScatter = vec3f(0.0);
  if (frost > 1e-4) {
    var envDiff = mix(frame.ground.rgb * frame.ground.w, frame.sky.rgb * frame.sky.w, clamp(dot(cn, frame.up.xyz) * 0.5 + 0.5, 0.0, 1.0));
    if (productStyle()) { envDiff = productStudioEnv(cn, 0.88) * 0.40; }
    else if (frame.up.w > 0.0) { envDiff = envReflect(cn, 0.88) * frame.up.w * 0.38; }
    var directDiff = vec3f(0.0);
    for (var li = 0u; li < frame.counts.x; li++) {
      let lg = frame.dirs[li];
      let ld = normalize(-lg.direction.xyz);
      let wrapNol = clamp((dot(cn, ld) + 0.25) / 1.25, 0.0, 1.0);
      directDiff += lg.color.rgb * lg.color.w * wrapNol * 0.28;
    }
    let sideTint = mix(vec3f(0.28, 0.30, 0.34), vec3f(0.54, 0.56, 0.59), clamp(dot(cn, frame.up.xyz) * 0.5 + 0.5, 0.0, 1.0));
    frostScatter = base * (envDiff + directDiff + sideTint * 0.36) * frost * 0.62;
  }

  // Energy-conserving dielectric composition: Beer-Lambert transmitted backdrop + Fresnel reflection + frosted scatter + emission.
  let rimDark = mix(1.0, 0.72, pow(1.0 - nov, 2.8) * smoothstep(1.15, 1.50, ior));
  let transmitted = backdropRgb * beer * rimDark;
  let bodyCol = mix(transmitted, transmitted * 0.45 + frostScatter, frost * 0.72);
  let outRgb = bodyCol * (vec3f(1.0) - glassRefl) + crGlass * glassRefl + object.emissive.rgb;
  let outAlpha = select(clamp(max(bgSample.a, max(glassF, (1.0 - trans) + frost * 0.65)), 0.08, 1.0), 1.0, refractParams.bgTop.w > 0.5);
  return vec4f(outRgb * select(1.0, outAlpha, refractParams.bgTop.w <= 0.5), outAlpha);
}
` : '');
