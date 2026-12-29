// The viewer's WGSL: common (R2c: shaders.ts split by program, shaders.ts the facade).
export const MAX_DIRECTIONAL = 4, MAX_POINT = 8, MAX_SPOT = 4;
export const POINT_SHADOW_START = MAX_DIRECTIONAL + MAX_SPOT, POINT_SHADOW_FACES = 6;
export const MAX_SHADOWS = POINT_SHADOW_START + POINT_SHADOW_FACES;
/** Byte sizes and offsets of the uniform blocks (kept with the WGSL below and packFrame in lights.ts). */
/** Clip planes at most (G19: a box section's six). */
export const MAX_CLIP_PLANES = 6;
export const FRAME_BYTES = 160 + MAX_DIRECTIONAL * 32 + MAX_POINT * 32 + MAX_SPOT * 64 + 80 + 16 + 96 + 16 + MAX_CLIP_PLANES * 16 + MAX_SHADOWS * 80 + 16 + MAX_SPOT * 16 + 16 + 48 + 16;
export const OBJECT_BYTES = 288, OBJECT_STRIDE = 512;
/** The WGSL every program starts with (internal: its frame and object blocks, its helpers). */
export const common = /* wgsl */ `
struct DirLight { direction: vec4f, color: vec4f }
struct PointLight { position: vec4f, color: vec4f }
struct SpotLight { position: vec4f, direction: vec4f, color: vec4f, cone: vec4f }
struct ShadowLight { viewProj: mat4x4f, params: vec4f }
struct Frame {
  viewProj: mat4x4f,
  eye: vec4f,
  forward: vec4f,
  sky: vec4f,
  ground: vec4f,
  up: vec4f,
  counts: vec4u,
  dirs: array<DirLight, ${MAX_DIRECTIONAL}>,
  points: array<PointLight, ${MAX_POINT}>,
  spots: array<SpotLight, ${MAX_SPOT}>,
  
  shadowViewProj: mat4x4f,
  shadow: vec4f,
  viewport: vec4f,
  
  invViewProj: mat4x4f,
  grid: vec4f,
  gridColor: vec4f,
  
  
  clipColor: vec4f,
  clips: array<vec4f, ${MAX_CLIP_PLANES}>,
  
  
  
  shadowLights: array<ShadowLight, ${MAX_SHADOWS}>,
  shadowActive: vec4u,
  spotShadowParams: array<vec4f, ${MAX_SPOT}>,
  pointShadowParams: vec4f,
  origin: vec4f,
  gridPhase: vec4f,
  gridAxis: vec4f,
  clipOutline: vec4f,
}
struct Object {
  model: mat4x4f,
  normalMatrix: mat4x4f,
  color: vec4f,
  params: vec4f,
  pick: vec4u,
  cap: vec4f,
  
  hatch: vec4f,
  
  finish: vec4f,
  finishAxis: vec4f,
  finishOrigin: vec4f,
  meshOrigin: vec4f,
  emissive: vec4f,
}
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var shadowMap: texture_depth_2d_array;
@group(0) @binding(2) var shadowSampler: sampler_comparison;
@group(0) @binding(3) var envMap: texture_2d<f32>;
@group(0) @binding(4) var envSampler: sampler;

@group(0) @binding(5) var capFront: texture_2d<f32>;

@group(0) @binding(6) var capFrontSamples: texture_multisampled_2d<u32>;

@group(0) @binding(7) var envIrradiance: texture_2d<f32>;
@group(0) @binding(8) var brdfLut: texture_2d<f32>;
fn envUv(d: vec3f) -> vec2f { let hasAz = abs(d.x) + abs(d.y) > 1e-7; let az = select(0.0, atan2(d.y, select(1.0, d.x, hasAz)), hasAz); return vec2f(az / 6.2831853 + 0.5, acos(clamp(d.z, -1.0, 1.0)) / 3.14159265); }
fn envReflect(d: vec3f, rough: f32) -> vec3f { return textureSampleLevel(envMap, envSampler, envUv(d), rough * f32(textureNumLevels(envMap) - 1u)).rgb; }
fn envDiffuse(n: vec3f) -> vec3f { return textureSampleLevel(envIrradiance, envSampler, envUv(n), 0.0).rgb; }
fn brdfScaleBias(nov: f32, rough: f32) -> vec2f { return textureSampleLevel(brdfLut, envSampler, clamp(vec2f(nov, rough), vec2f(1.0 / 128.0), vec2f(127.0 / 128.0)), 0.0).rg; }
@group(1) @binding(0) var<uniform> object: Object;
struct Instance { @location(3) c0: vec4f, @location(4) c1: vec4f, @location(5) c2: vec4f, @location(6) c3: vec4f, @location(7) color: vec4f }
fn instanceMatrix(i: Instance) -> mat4x4f { return mat4x4f(i.c0, i.c1, i.c2, i.c3); }
fn clipCount() -> u32 { return u32(abs(frame.clipColor.w) + 0.5); }
fn clipCutout() -> bool { return frame.clipColor.w < -0.5; }
fn clippedAway(world: vec3f) -> bool {
  let n = clipCount();
  if (n == 0u || (object.pick.z & 2u) == 0u) { return false; }
  if (clipCutout()) {
    for (var i = 0u; i < n; i++) { let p = frame.clips[i]; if (dot(p.xyz, world) >= p.w) { return false; } }
    return true;
  }
  for (var i = 0u; i < n; i++) { let p = frame.clips[i]; if (dot(p.xyz, world) < p.w) { return true; } }
  return false;
}
fn regionAlong(world: vec3f) -> vec3f {
  let dir = select(frame.forward.xyz, world - frame.eye.xyz, frame.eye.w > 0.5);
  let n = clipCount();
  var lo = -1e30; var hi = 1e30; var at = -1.0;
  if (clipCutout()) {
    for (var i = 0u; i < n; i++) {
      let p = frame.clips[i]; let den = dot(p.xyz, dir); let f = dot(p.xyz, world) - p.w;
      if (abs(den) < 1e-20) { if (f >= 0.0) { lo = 1e30; } continue; }
      let t = -f / den;
      if (den < 0.0) { lo = max(lo, t); } else if (t < hi) { hi = t; at = f32(i); }
    }
    if (lo >= hi) { return vec3f(0.0, 0.0, -1.0); }
    return vec3f(hi, 1e30, at);
  }
  for (var i = 0u; i < n; i++) {
    let p = frame.clips[i]; let den = dot(p.xyz, dir); let f = dot(p.xyz, world) - p.w;
    if (abs(den) < 1e-20) { if (f < 0.0) { hi = -1e30; } continue; }
    let t = -f / den;
    if (den > 0.0) { if (t > lo) { lo = t; at = f32(i); } } else { hi = min(hi, t); }
  }
  return vec3f(lo, hi, at);
}
fn capPoint(world: vec3f) -> vec4f {
  let r = regionAlong(world);
  if (r.z < 0.0 || r.x > r.y || r.x > 0.0 || (frame.eye.w > 0.5 && r.x <= -1.0)) { return vec4f(0.0); }
  let dir = select(frame.forward.xyz, world - frame.eye.xyz, frame.eye.w > 0.5);
  return vec4f(world + dir * r.x, 1.0 + r.z);
}
fn capPlane(q: vec4f) -> vec4f { return frame.clips[u32(q.w - 0.5)]; }
fn capFirst(pos: vec4f) -> bool {
  let p = textureLoad(capFront, vec2i(pos.xy), 0);
  return p.y > 0.5 && abs(p.x - pos.z) <= 1e-6;
}
fn probeKey(vi: u32, ii: u32) -> u32 {
  var h = ((object.pick.z >> 16u) * 0x9E3779B1u) ^ (vi * 0x85EBCA77u) ^ (ii * 0xC2B2AE3Du);
  h = (h ^ (h >> 15u)) * 0x2C1B3C6Du;
  h = (h ^ (h >> 12u)) * 0x297A2D39u;
  let k = (h ^ (h >> 15u)) & 0xFFFFu;
  return select(k, 1u, k == 0u);
}
fn capSampleDepth(world: vec3f) -> f32 {
  let clip = frame.viewProj * vec4f(world, 1.0);
  return clip.z / clip.w;
}
fn capFirstSample(pos: vec4f, key: u32, sample: u32) -> bool {
  return textureLoad(capFrontSamples, vec2i(pos.xy), i32(sample)).x == key;
}
fn capDepth(q: vec4f) -> f32 {
  if (q.w < 0.5) { return -1.0; }
  let c = frame.viewProj * vec4f(q.xyz, 1.0);
  if (c.w <= 0.0) { return -1.0; }
  let z = c.z / c.w;
  return select(-1.0, z, z >= 0.0 && z <= 1.0);
}
fn instanceNormal(i: Instance, n: vec3f) -> vec3f {
  let a = i.c0.xyz; let b = i.c1.xyz; let c = i.c2.xyz;
  return mat3x3f(cross(b, c), cross(c, a), cross(a, b)) * n;
}
`;
