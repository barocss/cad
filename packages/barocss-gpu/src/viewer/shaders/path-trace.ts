import { BVH_WGSL } from '../../compute/bvhWgsl.js';
import { materialLayerWGSL } from './material-layer.js';
import { outputStructWGSL, outputColorWGSL } from './output-color.js';
// The BVH uses the existing bounded traversal and packed source ids. Hit attributes are retained for shading.
const hitWGSL = /* wgsl */ `
struct Hit { t: f32, index: u32, uv: vec2f }
fn closestT(o: vec3f, d: vec3f, minT: f32, maxT: f32) -> Hit {
  var stack: array<i32, 64>; stack[0] = 0; var top = 1;
  var best = Hit(maxT, 0xffffffffu, vec2f(0.0));
  loop {
    if (top == 0) { break; } top--;
    let n = nodes[stack[top]];
    var lo = -INF; var hi = INF; var outside = false;
    for (var k = 0; k < 3; k++) {
      if (d[k] == 0.0) { if (o[k] < n.lo[k] || o[k] > n.hi[k]) { outside = true; } }
      else { let a = (n.lo[k] - o[k]) / d[k]; let b = (n.hi[k] - o[k]) / d[k]; lo = max(lo, min(a, b)); hi = min(hi, max(a, b)); }
    }
    if (outside || hi < max(lo, minT) || lo > best.t) { continue; }
    if (n.link >= 0) { stack[top] = n.link; stack[top + 1] = n.link + 1; top += 2; continue; }
    let start = -1 - n.link;
    for (var i = start; i < start + n.count; i++) {
      let tr = tris[i]; let e1 = tr.b - tr.a; let e2 = tr.c - tr.a;
      let h = cross(d, e2); let det = dot(e1, h);
      if (abs(det) < DET_TOL) { continue; }
      let s = o - tr.a; let u = dot(s, h) / det;
      if (u < 0.0 || u > 1.0) { continue; }
      let q = cross(s, e1); let v = dot(d, q) / det;
      if (v < 0.0 || u + v > 1.0) { continue; }
      let t = dot(e2, q) / det;
      if (t > minT && t < best.t) { best = Hit(t, u32(i), vec2f(u, v)); }
    }
  }
  return best;
}
fn closest(o: vec3f, d: vec3f, minT: f32) -> Hit { return closestT(o, d, minT, INF); }
`;
const dataWGSL = /* wgsl */ `
struct TraceMaterial { model: mat4x4f, color: vec4f, params: vec4f, finish: vec4f, finishAxis: vec4f, finishOrigin: vec4f, tex: vec4f, pbrMaps: vec4f, normalScale: vec4f, emissive: vec4f }
struct Attribute { n0: vec4f, n1: vec4f, n2: vec4f, c0: vec4f, c1: vec4f, c2: vec4f, uv01: vec4f, uv2: vec4f }
struct Light { position: vec4f, direction: vec4f, color: vec4f, cone: vec4f }
struct Params {
  eye: vec4f, right: vec4f, up: vec4f, forward: vec4f,
  sky: vec4f, ground: vec4f, size: vec4u, env: vec4f, upAxis: vec4f,
  clipMeta: vec4u,
  clipPlanes: array<vec4f, 6>,
  catcher: vec4f,
  catcherCenter: vec4f,
  catcherColor: vec4f,
  catcherKeyDir: vec4f,
  clipOutline: vec4f,
  floorDots: vec4f,
  catcherNormal: vec4f,
  backdrop: vec4f,
}
@group(0) @binding(2) var<storage, read> attrs: array<Attribute>;
@group(0) @binding(3) var<storage, read> materials: array<TraceMaterial>;
@group(0) @binding(4) var<storage, read_write> accumulation: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> guides: array<vec4f>;
@group(0) @binding(6) var<uniform> params: Params;
@group(0) @binding(7) var<storage, read> lights: array<Light>;
@group(0) @binding(8) var atlas: texture_2d_array<f32>;
@group(0) @binding(9) var dataAtlas: texture_2d_array<f32>;
@group(0) @binding(10) var<storage, read> envCdf: array<f32>;
@group(0) @binding(11) var guideAlbedoOut: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(12) var envHdr: texture_2d<f32>;
var<private> object: TraceMaterial;
var<private> rng: u32;
const PI = 3.14159265359;
fn random() -> f32 { rng ^= rng << 13u; rng ^= rng >> 17u; rng ^= rng << 5u; return f32(rng >> 8u) / 16777216.0; }
fn ggx(noh: f32, a: f32) -> f32 { let a2 = a * a; let f = (noh * a2 - noh) * noh + 1.0; return a2 / (PI * f * f); }
fn smith(nov: f32, nol: f32, a: f32) -> f32 { let a2 = a * a; return 0.5 / max(nol * sqrt(nov * nov * (1.0 - a2) + a2) + nov * sqrt(nol * nol * (1.0 - a2) + a2), 1e-5); }
fn schlick(f0: vec3f, voh: f32) -> vec3f { return f0 + (1.0 - f0) * pow(1.0 - voh, 5.0); }
fn address(p: vec2i, size: vec2i, repeat: bool) -> vec2i {
  if (repeat) { return (p % size + size) % size; } return clamp(p, vec2i(0), size - 1);
}
fn texel(uv: vec2f, layer: i32, flags: u32) -> vec4f {
  let size = vec2i(textureDimensions(atlas)); let repeat = (flags & 1u) != 0u;
  let p = uv * vec2f(size) - 0.5;
  if ((flags & 2u) != 0u) { return textureLoad(atlas, address(vec2i(floor(p + 0.5)), size, repeat), layer, 0); }
  let a = vec2i(floor(p)); let t = fract(p);
  return mix(mix(textureLoad(atlas, address(a, size, repeat), layer, 0), textureLoad(atlas, address(a + vec2i(1, 0), size, repeat), layer, 0), t.x),
    mix(textureLoad(atlas, address(a + vec2i(0, 1), size, repeat), layer, 0), textureLoad(atlas, address(a + vec2i(1), size, repeat), layer, 0), t.x), t.y);
}
fn dataTexel(uv: vec2f, layer: i32, flags: u32) -> vec4f {
  let size = vec2i(textureDimensions(dataAtlas)); let repeat = (flags & 1u) != 0u;
  let p = uv * vec2f(size) - 0.5;
  if ((flags & 2u) != 0u) { return textureLoad(dataAtlas, address(vec2i(floor(p + 0.5)), size, repeat), layer, 0); }
  let a = vec2i(floor(p)); let t = fract(p);
  return mix(mix(textureLoad(dataAtlas, address(a, size, repeat), layer, 0), textureLoad(dataAtlas, address(a + vec2i(1, 0), size, repeat), layer, 0), t.x),
    mix(textureLoad(dataAtlas, address(a + vec2i(0, 1), size, repeat), layer, 0), textureLoad(dataAtlas, address(a + vec2i(1), size, repeat), layer, 0), t.x), t.y);
}
fn mappedNormal(h: Hit, n: vec3f, uv: vec2f) -> vec3f {
  if (object.pbrMaps.x == 0.0 || all(object.normalScale.xy == vec2f(0.0))) { return n; }
  let tr = tris[h.index]; let a = attrs[tr.id];
  let duv1 = a.uv01.zw - a.uv01.xy; let duv2 = a.uv2.xy - a.uv01.xy;
  let det = duv1.x * duv2.y - duv1.y * duv2.x;
  if (!(abs(det) > 1e-20 && abs(det) < 1e20)) { return n; }
  let e1 = tr.b - tr.a; let e2 = tr.c - tr.a;
  let rawT = (e1 * duv2.y - e2 * duv1.y) / det;
  let rawB = (e2 * duv1.x - e1 * duv2.x) / det;
  let tangent = rawT - n * dot(n, rawT); let tangentLength = dot(tangent, tangent);
  if (!(tangentLength > 1e-12 && tangentLength < 1e30)) { return n; }
  let t = tangent * inverseSqrt(tangentLength); let crossNT = cross(n, t);
  let handed = dot(crossNT, rawB);
  if (!(abs(handed) > 1e-20 && abs(handed) < 1e30)) { return n; }
  let b = normalize(crossNT) * sign(handed);
  var mapped = dataTexel(uv, i32(object.pbrMaps.x), u32(object.pbrMaps.w) & 3u).rgb * 2.0 - 1.0;
  mapped = vec3f(mapped.xy * object.normalScale.xy, mapped.z);
  let largest = max(max(abs(mapped.x), abs(mapped.y)), abs(mapped.z));
  if (!(largest > 0.0)) { return n; }
  let exponent = frexp(largest).exp;
  mapped = normalize(ldexp(mapped, vec3i(-exponent)));
  let world = t * mapped.x + b * mapped.y + n * mapped.z;
  let worldLength = dot(world, world);
  if (!(worldLength > 1e-12 && worldLength < 1e30)) { return n; }
  return world * inverseSqrt(worldLength);
}
fn baseAt(h: Hit) -> vec4f {
  let a = attrs[tris[h.index].id]; let b = vec3f(1.0 - h.uv.x - h.uv.y, h.uv);
  let uv = a.uv01.xy * b.x + a.uv01.zw * b.y + a.uv2.xy * b.z;
  return (a.c0 * b.x + a.c1 * b.y + a.c2 * b.z) * object.color * texel(uv, i32(object.tex.x), u32(object.tex.w));
}
fn clippedAway(world: vec3f) -> bool {
  let count = min(params.clipMeta.x, 6u);
  for (var i = 0u; i < count; i++) {
    let pl = params.clipPlanes[i];
    if (dot(world, pl.xyz) < pl.w) { return true; }
  }
  return false;
}
struct CapHit { hit: bool, t: f32, normal: vec3f, materialIdx: u32 }
fn sectionCap(o: vec3f, d: vec3f) -> CapHit {
  let count = min(params.clipMeta.x, 6u);
  var out = CapHit(false, INF, vec3f(0.0, 0.0, 1.0), 0u);
  if (count == 0u) { return out; }
  var tEnter = 0.0;
  var tExit = INF;
  var enterIdx = -1;
  for (var i = 0u; i < count; i++) {
    let pl = params.clipPlanes[i];
    let denom = dot(d, pl.xyz);
    let dist = dot(o, pl.xyz) - pl.w;
    if (abs(denom) < 1e-8) {
      if (dist < 0.0) { return out; }
    } else {
      let t = -dist / denom;
      if (denom > 0.0) {
        if (t > tEnter) { tEnter = t; enterIdx = i32(i); }
      } else {
        tExit = min(tExit, t);
      }
    }
  }
  if (enterIdx < 0 || tEnter <= 1e-6 || tEnter >= tExit) { return out; }
  
  let probe = closest(o, d, tEnter + 1e-5);
  if (probe.index != 0xffffffffu) {
    let tr = tris[probe.index];
    let matIdx = u32(attrs[tr.id].n0.w);
    if (materials[matIdx].params.w <= 1.5) {
      let rawGn = cross(tr.b - tr.a, tr.c - tr.a);
      if (dot(rawGn, d) > 0.0) {
        let pl = params.clipPlanes[u32(enterIdx)];
        out = CapHit(true, tEnter, -normalize(pl.xyz), matIdx);
      }
    }
  }
  return out;
}
fn isoHatchColor(world: vec3f, n: vec3f, base: vec3f) -> vec3f {
  if (params.clipMeta.y == 0u) { return base; }
  let frame = basis(n);
  let u = dot(world, frame[0]);
  let v = dot(world, frame[1]);
  let phase = fract((u + v) * 0.35);
  let stripe = select(1.0, 0.42, phase < 0.16);
  return mix(base * 0.85, vec3f(0.14, 0.17, 0.22), 1.0 - stripe);
}
fn safeRawGeoNormal(triIdx: u32, bary: vec3f) -> vec3f {
  let tr = tris[triIdx];
  let attr = attrs[tr.id];
  let e1 = tr.b - tr.a;
  let e2 = tr.c - tr.a;
  let c = cross(e1, e2);
  let c2 = dot(c, c);
  let sin2 = c2 / max(dot(e1, e1) * dot(e2, e2), 1e-30);
  let nInterp = attr.n0.xyz * bary.x + attr.n1.xyz * bary.y + attr.n2.xyz * bary.z;
  let nLen2 = dot(nInterp, nInterp);
  let hasN = nLen2 > 1e-12;
  let nUnit = select(vec3f(0.0, 0.0, 1.0), nInterp * inverseSqrt(max(nLen2, 1e-12)), hasN);
  let planarVerts = hasN && dot(attr.n0.xyz, attr.n1.xyz) > 0.9999 && dot(attr.n0.xyz, attr.n2.xyz) > 0.9999;
  let useVertN = hasN && (sin2 < 1e-6 || c2 <= 1e-20 || (planarVerts && sin2 < 1e-2));
  let cUnit = select(vec3f(0.0, 0.0, 1.0), c * inverseSqrt(max(c2, 1e-30)), c2 > 1e-30);
  return select(cUnit, nUnit, useVertN);
}
fn wireMeshApertureHit(world: vec3f, rawGn: vec3f) -> bool {
  if ((u32(object.finish.x + 0.5) & 31u) != 14u || object.tex.z <= 0.0) { return true; }
  let rM = meshAxes();
  let nlM = normalize(transpose(rM) * rawGn);
  let wm = triplanarWireMeshOpen(meshPoint(world), nlM, max(object.finish.y, 1e-6), 0.0, object.tex.z);
  return wm.y >= 0.5;
}
fn surfaceSkipGhost(o: vec3f, d: vec3f, allowGhost: bool) -> Hit {
  var minT = 0.0;
  for (var layer = 0; layer < 128; layer++) {
    let h = closest(o, d, minT); if (h.index == 0xffffffffu) { return h; }
    let world = o + d * h.t;
    if (clippedAway(world)) {
      minT = h.t + max(1e-5, abs(h.t) * 4e-6);
      continue;
    }
    let tr = tris[h.index]; let attr = attrs[tr.id]; object = materials[u32(attr.n0.w)];
    if (!allowGhost && object.params.w > 1.5) {
      minT = h.t + max(1e-7, abs(h.t) * 2e-7);
      continue;
    }
    let base = baseAt(h); let bary = vec3f(1.0 - h.uv.x - h.uv.y, h.uv);
    let rawGeoN = safeRawGeoNormal(h.index, bary);
    let back = dot(rawGeoN, d) >= 0.0;
    let transmissive = object.normalScale.z > 0.0;
    if (object.params.w > 1.5) {
      if (!back) { return h; }
      minT = h.t + max(1e-7, abs(h.t) * 2e-7);
      continue;
    }
    let hitProb = select(base.a, 1.0, transmissive);
    if ((!back || object.tex.y > 0.5 || transmissive) && base.a >= object.tex.z && wireMeshApertureHit(world, rawGeoN) && random() < hitProb) { return h; }
    minT = h.t + max(1e-5, abs(h.t) * 4e-6);
  }
  return Hit(INF, 0xffffffffu, vec2f(0.0));
}
fn surface(o: vec3f, d: vec3f) -> Hit { return surfaceSkipGhost(o, d, false); }

fn shadowTransmittance(o: vec3f, d: vec3f, maxT: f32) -> vec3f {
  if (maxT <= 0.0) { return vec3f(1.0); }
  var minT = 0.0;
  var glassHits = 0;
  var trans = vec3f(1.0);
  for (var layer = 0; layer < 128; layer++) {
    let h = closest(o, d, minT);
    if (h.index == 0xffffffffu || h.t >= maxT) { return trans; }
    let world = o + d * h.t;
    let stepEps = max(1e-5, abs(h.t) * 4e-6);
    if (clippedAway(world)) {
      minT = h.t + stepEps;
      continue;
    }
    let tr = tris[h.index];
    let attr = attrs[tr.id];
    object = materials[u32(attr.n0.w)];
    if (object.params.w > 1.5) {
      minT = h.t + stepEps;
      continue;
    }
    let base = baseAt(h);
    let bary = vec3f(1.0 - h.uv.x - h.uv.y, h.uv);
    let rawGeoN = safeRawGeoNormal(h.index, bary);
    let back = dot(rawGeoN, d) >= 0.0;
    let transmissive = object.normalScale.z > 0.0;
    if ((!back || object.tex.y > 0.5 || transmissive) && base.a >= object.tex.z && wireMeshApertureHit(world, rawGeoN)) {
      if (transmissive) {
        let uv = attr.uv01.xy * bary.x + attr.uv01.zw * bary.y + attr.uv2.xy * bary.z;
        let mapFlags = u32(object.pbrMaps.w);
        var rough = object.params.y;
        var metal = object.params.x;
        if (object.pbrMaps.y > 0.0) { rough *= dataTexel(uv, i32(object.pbrMaps.y), (mapFlags >> 2u) & 3u).g; }
        if (object.pbrMaps.z > 0.0) { metal *= dataTexel(uv, i32(object.pbrMaps.z), (mapFlags >> 4u) & 3u).b; }
        metal = clamp(metal, 0.0, 1.0);
        let clearTrans = clamp(object.normalScale.z, 0.0, 1.0) * (1.0 - metal);
        if (clearTrans >= 0.5 && rough < 0.25) {
          if (glassHits >= 10 || max(max(trans.r, trans.g), trans.b) < 0.05) { return vec3f(0.0); }
          glassHits++;
          let ior = clamp(object.normalScale.w, 1.0, 2.5);
          let r0 = (ior - 1.0) / (ior + 1.0);
          let f0 = r0 * r0;
          let rawTint = clamp(base.rgb, vec3f(0.0), vec3f(1.0));
          let tintLum = dot(rawTint, vec3f(0.2126, 0.7152, 0.0722));
          let tintMax = max(rawTint.r, max(rawTint.g, rawTint.b));
          let tintMin = min(rawTint.r, min(rawTint.g, rawTint.b));
          let tintSat = (tintMax - tintMin) / max(tintMax, 1e-4);
          let darkTint = (1.0 - smoothstep(0.01, 0.12, tintLum)) * (1.0 - smoothstep(0.35, 0.65, tintSat));
          let tintWeight = mix(0.12, 0.72, darkTint);
          trans *= clamp(mix(vec3f(1.0), rawTint, tintWeight) * (1.0 - f0), vec3f(0.05), vec3f(0.985));
          minT = h.t + stepEps;
          continue;
        }
        return vec3f(0.0);
      }
      if (random() < base.a) { return vec3f(0.0); }
    }
    minT = h.t + stepEps;
  }
  return vec3f(0.0);
}
fn creviceProbe(o: vec3f, d: vec3f, gn: vec3f, maxT: f32) -> f32 {
  let h = closestT(o, d, 0.0, maxT);
  if (h.index == 0xffffffffu) { return 0.0; }
  let hw = o + d * h.t;
  if (clippedAway(hw)) { return 0.0; }
  let tr = tris[h.index];
  let attr = attrs[tr.id];
  let m = materials[u32(attr.n0.w)];
  if (m.params.w > 1.5 || m.normalScale.z > 0.5) { return 0.0; }
  if ((u32(m.finish.x + 0.5) & 31u) == 14u && m.tex.z > 0.0) { return 0.0; }
  let rawN = safeRawGeoNormal(h.index, vec3f(1.0 - h.uv.x - h.uv.y, h.uv));
  let hitGn = select(-rawN, rawN, dot(rawN, d) < 0.0);
  let wallK = 1.0 - smoothstep(0.35, 0.72, dot(hitGn, gn));
  return wallK * (1.0 - smoothstep(maxT * 0.45, maxT, h.t));
}
fn microCreviceOcc(origin: vec3f, gn: vec3f, maxT: f32) -> f32 {
  let fr = basis(gn);
  let phi = random() * 1.5707963;
  let sinEl = 0.08 + 0.24 * random();
  let cosEl = sqrt(max(0.0, 1.0 - sinEl * sinEl));
  let c = cos(phi) * cosEl; let s = sin(phi) * cosEl;
  let a0 = creviceProbe(origin, normalize(fr * vec3f(c, s, sinEl)), gn, maxT);
  let b0 = creviceProbe(origin, normalize(fr * vec3f(-c, -s, sinEl)), gn, maxT);
  let a1 = creviceProbe(origin, normalize(fr * vec3f(-s, c, sinEl)), gn, maxT);
  let b1 = creviceProbe(origin, normalize(fr * vec3f(s, -c, sinEl)), gn, maxT);
  let enc0 = min(a0, b0);
  let enc1 = min(a1, b1);
  let single = max(max(a0, b0), max(a1, b1));
  return clamp(max(enc0, enc1) * 0.92 + 0.28 * min(enc0, enc1) + 0.24 * single * single, 0.0, 1.0);
}
fn roundedEdgeNormal(world: vec3f, gn: vec3f, n: vec3f, v: vec3f, matIdx: u32, r: f32, determ: bool) -> vec3f {
  let rng0 = rng;
  let fr = basis(gn);
  let aim = world - gn * r;
  var nSum = n * 0.25;
  var diffHit = false;
  let basePhi = select(random() * 1.5707963, 0.3926991, determ);
  for (var k = 0; k < 4; k++) {
    let ang = basePhi + f32(k) * 1.5707963;
    let rad = select(r * 2.0 * sqrt(0.15 + 0.85 * random()), r * 1.45, determ);
    let orig = world + (fr[0] * cos(ang) + fr[1] * sin(ang)) * rad + gn * r;
    let toT = aim - orig;
    let maxT = length(toT);
    let pd = toT / max(maxT, 1e-6);
    let h = closestT(orig, pd, 0.0, maxT);
    if (h.index == 0xffffffffu) { continue; }
    let hp = orig + pd * h.t;
    let dHit = length(hp - world);
    if (clippedAway(hp) || dHit > r * 1.75) { continue; }
    let tr = tris[h.index];
    let attr = attrs[tr.id];
    if (u32(attr.n0.w) != matIdx) { continue; }
    let hb = vec3f(1.0 - h.uv.x - h.uv.y, h.uv);
    let hn = normalize(attr.n0.xyz * hb.x + attr.n1.xyz * hb.y + attr.n2.xyz * hb.z);
    if (dot(hn, gn) < -0.25) { continue; }
    if (dot(hn, n) < 0.94) { diffHit = true; }
    nSum += hn * (1.0 - smoothstep(0.0, r * 1.65, dHit));
  }
  rng = rng0;
  if (!diffHit || dot(nSum, nSum) < 1e-8) { return n; }
  var bn = normalize(nSum);
  if (dot(bn, gn) < 0.25) { bn = normalize(bn + gn * (0.25 - dot(bn, gn))); }
  if (dot(bn, v) < 0.06) { bn = normalize(bn + v * (0.06 - dot(bn, v))); }
  return bn;
}
fn misBalance(pdfA: f32, pdfB: f32) -> f32 {
  let denom = pdfA + pdfB;
  return select(0.0, pdfA / denom, denom > 1e-12);
}
fn cdfLowerBound(start: u32, count: u32, u: f32) -> u32 {
  var lo = 0u;
  var hi = count - 1u;
  while (lo < hi) {
    let mid = (lo + hi) >> 1u;
    if (envCdf[start + mid] < u) { lo = mid + 1u; } else { hi = mid; }
  }
  return lo;
}
struct EnvSample { dir: vec3f, radiance: vec3f, pdf: f32 }
fn hdrTexel(uv: vec2f) -> vec4f {
  let size = vec2i(textureDimensions(envHdr));
  let p = uv * vec2f(size) - 0.5;
  let a = vec2i(floor(p));
  let t = fract(p);
  let x0 = (a.x % size.x + size.x) % size.x;
  let x1 = ((a.x + 1) % size.x + size.x) % size.x;
  let y0 = clamp(a.y, 0, size.y - 1);
  let y1 = clamp(a.y + 1, 0, size.y - 1);
  return mix(
    mix(textureLoad(envHdr, vec2i(x0, y0), 0), textureLoad(envHdr, vec2i(x1, y0), 0), t.x),
    mix(textureLoad(envHdr, vec2i(x0, y1), 0), textureLoad(envHdr, vec2i(x1, y1), 0), t.x),
    t.y,
  );
}
fn sampleEnvTex(uv: vec2f) -> vec3f {
  if (params.env.x < -0.5) { return hdrTexel(uv).rgb * params.env.y; }
  return texel(uv, i32(params.env.x), 1u).rgb * params.env.y;
}
fn sampleEnvImportance() -> EnvSample {
  let w = params.clipMeta.z;
  let h = params.clipMeta.w;
  if (w == 0u || h == 0u || abs(params.env.x) <= 0.5) { return EnvSample(vec3f(0.0, 0.0, 1.0), vec3f(0.0), 0.0); }
  let u1 = clamp(random(), 0.0, 0.999999);
  let u2 = clamp(random(), 0.0, 0.999999);
  let y = cdfLowerBound(4u, h, u1);
  let rowStart = 4u + h + y * w;
  let x = cdfLowerBound(rowStart, w, u2);
  let pRow = select(envCdf[4u + y] - envCdf[4u + y - 1u], envCdf[4u], y == 0u);
  let pCol = select(envCdf[rowStart + x] - envCdf[rowStart + x - 1u], envCdf[rowStart], x == 0u);
  let uv = vec2f((f32(x) + 0.5) / f32(w), (f32(y) + 0.5) / f32(h));
  let phi = (uv.x - 0.5) * 2.0 * PI;
  let theta = uv.y * PI;
  let sinT = max(1e-4, sin(theta));
  let dir = vec3f(sinT * cos(phi), sinT * sin(phi), cos(theta));
  let pdf = max(0.0, pRow * pCol * f32(w * h) / (2.0 * PI * PI * sinT));
  let rad = sampleEnvTex(uv);
  return EnvSample(dir, rad, pdf);
}
fn envImportancePdf(d: vec3f) -> f32 {
  let w = params.clipMeta.z;
  let h = params.clipMeta.w;
  if (w == 0u || h == 0u || abs(params.env.x) <= 0.5) { return 0.0; }
  let hasAz = abs(d.x) + abs(d.y) > 1e-7;
  let az = select(0.0, atan2(d.y, select(1.0, d.x, hasAz)), hasAz);
  let u = az / (2.0 * PI) + 0.5;
  let v = acos(clamp(d.z, -1.0, 1.0)) / PI;
  let x = min(w - 1u, u32(max(0.0, u * f32(w))));
  let y = min(h - 1u, u32(max(0.0, v * f32(h))));
  let rowStart = 4u + h + y * w;
  let pRow = select(envCdf[4u + y] - envCdf[4u + y - 1u], envCdf[4u], y == 0u);
  let pCol = select(envCdf[rowStart + x] - envCdf[rowStart + x - 1u], envCdf[rowStart], x == 0u);
  let sinT = max(1e-4, sin(((f32(y) + 0.5) / f32(h)) * PI));
  return max(0.0, pRow * pCol * f32(w * h) / (2.0 * PI * PI * sinT));
}
fn environment(d: vec3f) -> vec3f {
  if (abs(params.env.x) > 0.5) {
    let hasAz = abs(d.x) + abs(d.y) > 1e-7;
    let az = select(0.0, atan2(d.y, select(1.0, d.x, hasAz)), hasAz);
    let uv = vec2f(az / (2.0 * PI) + 0.5, acos(clamp(d.z, -1.0, 1.0)) / PI);
    return sampleEnvTex(uv);
  }
  return mix(params.ground.rgb, params.sky.rgb, clamp(dot(d, params.upAxis.xyz) * 0.5 + 0.5, 0.0, 1.0)) * params.sky.w;
}
fn basis(n: vec3f) -> mat3x3f { let t = normalize(select(cross(n, vec3f(1, 0, 0)), cross(n, vec3f(0, 1, 0)), abs(n.x) > 0.7)); return mat3x3f(t, cross(n, t), n); }
fn diskShadowRay(normal: vec3f, to: vec3f, radius: f32) -> vec4f {
  let normalSize = max(max(abs(normal.x), abs(normal.y)), abs(normal.z));
  if (!(normalSize > 0.0)) { return vec4f(0.0); }
  let n = normalize(ldexp(normal, vec3i(-frexp(normalSize).exp)));
  let r = sqrt(random()); let phi = 2.0 * PI * random();
  let disk = basis(n) * vec3f(r * cos(phi), r * sin(phi), 0.0);
  let largest = max(max(max(abs(to.x), abs(to.y)), abs(to.z)), radius);
  if (!(largest > 0.0) || (bitcast<u32>(largest) & 0x7f800000u) == 0x7f800000u) { return vec4f(0.0); }
  let exponent = frexp(largest).exp;
  let scaled = ldexp(to, vec3i(-exponent)) + disk * ldexp(radius, -exponent);
  let scaledSize = max(max(abs(scaled.x), abs(scaled.y)), abs(scaled.z));
  if (!(scaledSize > 0.0)) { return vec4f(0.0); }
  let scaleExponent = frexp(scaledSize).exp;
  let ray = ldexp(scaled, vec3i(-scaleExponent)); let rayLength = length(ray);
  let distanceParts = frexp(rayLength); let distanceExponent = exponent + scaleExponent + distanceParts.exp;
  let bound = frexp(INF); var distance = INF;
  if (distanceExponent < bound.exp || (distanceExponent == bound.exp && distanceParts.fract < bound.fract)) { distance = ldexp(distanceParts.fract, distanceExponent); }
  return vec4f(ray / rayLength, distance);
}
fn halfSample(n: vec3f, along: vec3f, a: f32, k: f32) -> vec3f {
  var frame = basis(n); if (k > 0.0) { frame = mat3x3f(along, cross(n, along), n); }
  let phi = random() * 2.0 * PI; let r = random(); let slope = sqrt(r / max(1.0 - r, 1e-7));
  let ab2 = select(vec2f(a, a), anisoAlphas(a, k), k > 0.0);
  return normalize(frame * vec3f(ab2.x * slope * cos(phi), ab2.y * slope * sin(phi), 1.0));
}
fn weights(metal: f32, coat: f32) -> vec3f { let c = 0.25 * coat; let s = (0.25 + 0.5 * metal) * (1.0 - c); return vec3f(1.0 - c - s, s, c); }
fn pdf(v: vec3f, l: vec3f, layer: Layer, w: vec3f) -> f32 {
  let h = normalize(v + l); let noh = max(dot(layer.n, h), 0.0); let voh = max(dot(v, h), 1e-7);
  let a = layer.rough * layer.rough;
  var dist = ggx(noh, a); if (layer.aniso > 0.0) { dist = ggxAniso(layer.n, h, layer.along, a, layer.aniso); }
  let spec = dist * noh / (4.0 * voh);
  let coat = ggx(max(dot(layer.coatN, h), 0.0), layer.coatRough * layer.coatRough) * max(dot(layer.coatN, h), 0.0) / (4.0 * voh);
  return w.x * max(dot(layer.n, l), 0.0) / PI + w.y * spec + w.z * coat;
}
fn primary(pixel: vec2f) -> vec3f {
  let q = pixel / vec2f(params.size.xy) * 2.0 - 1.0;
  return params.right.xyz * q.x * params.right.w - params.up.xyz * q.y * params.up.w;
}
fn r2Jitter(pixel: vec2u, sampleIdx: u32) -> vec2f {
  let shift = vec2f(
    fract(52.9829189 * fract(0.06711056 * f32(pixel.x) + 0.00583715 * f32(pixel.y))),
    fract(52.9829189 * fract(0.06711056 * f32(pixel.y) + 0.00583715 * f32(pixel.x) + 0.3712))
  );
  let n = f32(sampleIdx + 1u);
  return fract(shift + vec2f(0.7548776662 * n, 0.5698402910 * n));
}
fn floorDotsOverlay(fw: vec3f, distEye: f32) -> f32 {
  if (params.floorDots.w <= 0.0 || params.floorDots.x <= 0.0) { return 0.0; }
  let upN = normalize(params.catcherNormal.xyz);
  let e2 = normalize(select(cross(upN, vec3f(1.0, 0.0, 0.0)), cross(upN, vec3f(0.0, 1.0, 0.0)), abs(upN.x) > 0.9));
  let e1 = cross(e2, upN);
  let uv = vec2f(dot(fw, e1), dot(fw, e2));
  let cell = max(params.floorDots.x, 1e-4);
  let major = max(1.0, params.floorDots.y);
  let pxWorld = 2.0 * params.up.w / f32(params.size.y) * select(1.0, distEye, params.eye.w > 0.0);
  let cMin = uv / cell;
  let dMin = length(fract(cMin + 0.5) - 0.5) * cell;
  let rMin = max(cell * 0.045, pxWorld * 0.9);
  let minor = 1.0 - smoothstep(rMin - pxWorld * 0.65, rMin + pxWorld * 0.65, dMin);
  let majCell = cell * major;
  let cMaj = uv / majCell;
  let dMaj = length(fract(cMaj + 0.5) - 0.5) * majCell;
  let rMaj = max(majCell * 0.018, pxWorld * 1.45);
  let maj = 1.0 - smoothstep(rMaj - pxWorld * 0.65, rMaj + pxWorld * 0.65, dMaj);
  return max(minor * 0.55, maj * 0.95) * params.floorDots.w;
}
fn traceShadowCatcher(o: vec3f, d: vec3f, pixel: vec2u, sampleIdx: u32) -> vec4f {
  let hasCatcher = params.catcher.w >= 0.5;
  let hasDots = params.floorDots.w > 0.0;
  if (!hasCatcher && !hasDots) { return vec4f(0.0); }
  let upN = normalize(params.catcherNormal.xyz);
  let denom = dot(d, upN);
  if (denom >= -1e-6) { return vec4f(0.0); }
  let floorH = select(params.floorDots.z, params.catcher.x, hasCatcher);
  let tFloor = (floorH - dot(o, upN)) / denom;
  if (tFloor <= 1e-4) { return vec4f(0.0); }
  let fw = o + d * tFloor;
  let radius = select(max(1.0, params.floorDots.x * params.floorDots.y * 5.0), params.catcher.z, hasCatcher && params.catcher.z > 0.0);
  let edgeFade = select(1.0, smoothstep(radius, radius * 0.25, length(fw - params.catcherCenter.xyz)), radius > 0.0 && hasCatcher);
  var sAlpha = 0.0;
  var sRgb = vec3f(0.0);
  if (hasCatcher && edgeFade > 1e-4) {
    let fo = fw + upN * max(1e-4, length(fw) * 1e-5);
    let uAo = r2Jitter(pixel, sampleIdx * 2u);
    let rAo = sqrt(uAo.x);
    let phiAo = uAo.y * 2.0 * PI;
    let aoDir = basis(upN) * vec3f(rAo * cos(phiAo), rAo * sin(phiAo), sqrt(max(0.0, 1.0 - rAo * rAo)));
    let aoHit = surface(fo, aoDir);
    let nearCut = max(select(1.0, radius * 0.55, radius > 0.0), 1e-3);
    let contactDist = max(params.catcherNormal.w, 1e-3);
    var aoVis = 1.0;
    var coreAlpha = 0.0;
    if (aoHit.index != 0xffffffffu) {
      let aoTrans = shadowTransmittance(fo, aoDir, INF);
      let aoOcc = clamp(1.0 - dot(aoTrans, vec3f(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
      let closeK = 1.0 - smoothstep(0.015 * nearCut, nearCut, aoHit.t);
      aoVis = 1.0 - aoOcc * (0.28 + 0.72 * closeK);
      let coreK = (1.0 - smoothstep(0.0, contactDist, aoHit.t)) * aoOcc;
      let contactOpacity = clamp(params.catcher.y * 1.62, 0.0, 0.92);
      coreAlpha = coreK * contactOpacity;
    }
    var keyVis = 1.0;
    let keyDir = params.catcherKeyDir.xyz;
    let keyW = clamp(params.catcherColor.w, 0.0, 1.0);
    if (dot(keyDir, keyDir) > 1e-6 && keyW > 0.0) {
      let uK = r2Jitter(pixel + vec2u(37u, 19u), sampleIdx * 2u + 1u);
      let rK = sqrt(uK.x) * max(params.catcherCenter.w, 0.0);
      let phiK = uK.y * 2.0 * PI;
      let kDir = normalize(basis(normalize(keyDir)) * vec3f(rK * cos(phiK), rK * sin(phiK), 1.0));
      if (dot(kDir, upN) > 0.02) {
        let keyTrans = shadowTransmittance(fo, kDir, INF);
        keyVis = clamp(dot(keyTrans, vec3f(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
      }
    }
    let vis = clamp(mix(aoVis, keyVis, keyW), 0.0, 1.0);
    let wideAlpha = (1.0 - vis) * params.catcher.y;
    sAlpha = clamp(max(wideAlpha, coreAlpha) * edgeFade, 0.0, 0.94);
    sRgb = params.catcherColor.rgb * sAlpha;
  }
  if (hasDots) {
    let dotFade = smoothstep(radius * 1.4, radius * 0.25, length(fw - params.catcherCenter.xyz)) * smoothstep(0.04, 0.22, abs(denom));
    let dAlpha = clamp(floorDotsOverlay(fw, tFloor) * dotFade, 0.0, 0.9);
    let dCol = vec3f(0.18, 0.22, 0.28);
    let outA = sAlpha + dAlpha * (1.0 - sAlpha);
    let outRgb = sRgb + dCol * dAlpha * (1.0 - sAlpha);
    return vec4f(outRgb, outA);
  }
  return vec4f(sRgb, sAlpha);
}
@compute @workgroup_size(8, 8) fn trace(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= params.size.xy)) { return; }
  let index = id.y * params.size.x + id.x;
  rng = ((index + 1u) * 747796405u) ^ ((params.size.z + 1u) * 2891336453u); if (rng == 0u) { rng = 1u; }
  let offset = primary(vec2f(id.xy) + r2Jitter(id.xy, params.size.z));
  var o = params.eye.xyz; var d = normalize(params.forward.xyz + offset);
  if (params.eye.w == 0.0) { o += offset; d = params.forward.xyz; }
  else if (params.ground.w > 0.0 && params.forward.w > 0.0) {
    let focusPt = o + (params.forward.xyz + offset) * params.forward.w;
    let uLens = r2Jitter(id.xy + vec2u(73u, 151u), params.size.z);
    let rLens = sqrt(uLens.x) * params.ground.w;
    let phiLens = uLens.y * 2.0 * PI;
    let lensOff = params.right.xyz * (rLens * cos(phiLens)) + params.up.xyz * (rLens * sin(phiLens));
    o += lensOff;
    d = normalize(focusPt - o);
  }
  if (params.size.z == 0u) {
    let center = primary(vec2f(id.xy) + 0.5);
    let co = select(params.eye.xyz + center, params.eye.xyz, params.eye.w > 0.0);
    let cd = select(params.forward.xyz, normalize(params.forward.xyz + center), params.eye.w > 0.0);
    var minGuideT = 0.0;
    var h = Hit(INF, 0xffffffffu, vec2f(0.0));
    var guideGlassSteps = 0;
    for (var gl = 0; gl < 32; gl++) {
      let cand = closest(co, cd, minGuideT);
      if (cand.index == 0xffffffffu) { break; }
      let gw = co + cd * cand.t;
      if (clippedAway(gw)) { minGuideT = cand.t + max(1e-5, abs(cand.t) * 4e-6); continue; }
      let gtr = tris[cand.index];
      let gAttr = attrs[gtr.id];
      object = materials[u32(gAttr.n0.w)];
      if (object.params.w > 1.5) { minGuideT = cand.t + max(1e-7, abs(cand.t) * 2e-7); continue; }
      let gbase = baseAt(cand);
      let gb0 = vec3f(1.0 - cand.uv.x - cand.uv.y, cand.uv);
      let gback = dot(safeRawGeoNormal(cand.index, gb0), cd) >= 0.0;
      let gtrans = object.normalScale.z > 0.0;
      if ((!gback || object.tex.y > 0.5 || gtrans) && gbase.a >= max(object.tex.z, 1e-3)) {
        
        let gb = gb0;
        let gUv0 = gAttr.uv01.xy * gb.x + gAttr.uv01.zw * gb.y + gAttr.uv2.xy * gb.z;
        let gFlags0 = u32(object.pbrMaps.w);
        var gRough0 = object.params.y;
        var gMetal0 = object.params.x;
        if (object.pbrMaps.y > 0.0) { gRough0 *= dataTexel(gUv0, i32(object.pbrMaps.y), (gFlags0 >> 2u) & 3u).g; }
        if (object.pbrMaps.z > 0.0) { gMetal0 *= dataTexel(gUv0, i32(object.pbrMaps.z), (gFlags0 >> 4u) & 3u).b; }
        let gClearTrans = clamp(object.normalScale.z, 0.0, 1.0) * (1.0 - clamp(gMetal0, 0.0, 1.0));
        if (gClearTrans >= 0.5 && gRough0 < 0.15 && guideGlassSteps < 10) {
          guideGlassSteps++;
          h = cand;
          minGuideT = cand.t + max(1e-5, abs(cand.t) * 4e-6);
          continue;
        }
        h = cand;
        break;
      }
      minGuideT = cand.t + max(1e-5, abs(cand.t) * 4e-6);
    }
    let gCap = sectionCap(co, cd);
    var guide = vec4f(0.0);
    var guideAlb = vec4f(0.0);
    if (gCap.hit && gCap.t < h.t) {
      let capMat = materials[gCap.materialIdx];
      guide = vec4f(gCap.normal, gCap.t);
      guideAlb = vec4f(sqrt(clamp(capMat.color.rgb, vec3f(0.0), vec3f(1.0))), 0.0);
    } else if (h.index != 0xffffffffu) {
      let tr = tris[h.index]; let attr = attrs[tr.id]; object = materials[u32(attr.n0.w)];
      let gbary = vec3f(1.0 - h.uv.x - h.uv.y, h.uv);
      let gw = co + cd * h.t;
      let gRawGn = safeRawGeoNormal(h.index, gbary);
      let gEntering = dot(gRawGn, cd) < 0.0;
      let gGn = select(-gRawGn, gRawGn, gEntering);
      let gNraw = attr.n0.xyz * gbary.x + attr.n1.xyz * gbary.y + attr.n2.xyz * gbary.z;
      let gNlen2 = dot(gNraw, gNraw);
      var gN = select(gGn, gNraw * inverseSqrt(max(gNlen2, 1e-12)), gNlen2 > 1e-12);
      if (dot(gN, gGn) < 0.0) { gN = -gN; }
      let gUv = attr.uv01.xy * gbary.x + attr.uv01.zw * gbary.y + attr.uv2.xy * gbary.z;
      gN = mappedNormal(h, gN, gUv);
      let gMatBevel = f32(u32(object.tex.w) >> 4u) * 0.001;
      let gBevel = select(params.upAxis.w, gMatBevel, gMatBevel > 0.0);
      if (gBevel > 0.0 && object.normalScale.z <= 0.0) {
        gN = roundedEdgeNormal(gw, gGn, gN, -cd, u32(attr.n0.w), gBevel, true);
      }
      let gMapFlags = u32(object.pbrMaps.w);
      var gRough = object.params.y;
      if (object.pbrMaps.y > 0.0) { gRough *= dataTexel(gUv, i32(object.pbrMaps.y), (gMapFlags >> 2u) & 3u).g; }
      let gFootprint = 2.0 * params.up.w / f32(params.size.y) * select(1.0, h.t, params.eye.w > 0.0);
      let gLayer = finishLayer(meshPoint(gw), gN, clamp(gRough, 0.04, 1.0), gFootprint);
      let gRawBase = baseAt(h).rgb;
      let gEm = max(object.emissive.rgb, vec3f(0.0));
      let gIsEm = object.emissive.w > 0.0 && any(gEm > vec3f(0.0));
      guide = vec4f(gLayer.n, h.t);
      let gGuideRgb = select(gRawBase * gLayer.albedoScale * mix(0.45, 1.0, gLayer.specOcc), gEm, gIsEm);
      let gTag = select(select(0.0, 0.5, guideGlassSteps > 0), 1.0, object.finish.x > 0.5 || gIsEm);
      guideAlb = vec4f(sqrt(clamp(gGuideRgb, vec3f(0.0), vec3f(1.0))), gTag);
    }
    guides[index] = guide;
    textureStore(guideAlbedoOut, vec2i(id.xy), guideAlb);
  }
  var throughput = vec3f(1.0); var radiance = vec3f(0.0); var alpha = 0.0;
  let primaryDir = d;
  var primaryPass = true;
  var ghostSteps = 0u;
  var transSteps = 0u;
  var bounce = 0u;
  var lastBrdfPdf = 0.0;
  var prevWasDelta = true;
  var flatGlassKnee = 0.0;
  var hadGlassRefract = false;
  var hadGlassRefl = false;
  for (var iter = 0u; iter < 32u; iter++) {
    if (bounce >= params.size.w) { break; }
    let h = surfaceSkipGhost(o, d, primaryPass);
    let cap = sectionCap(o, d);
    if (cap.hit && cap.t < h.t) {
      if (primaryPass) { alpha = 1.0; }
      let capWorld = o + d * cap.t;
      let capMat = materials[cap.materialIdx];
      var capColor = isoHatchColor(capWorld, cap.normal, capMat.color.rgb);
      let capOrigin = capWorld + cap.normal * max(1e-5, length(capWorld) * 1e-6);
      var capLit = capColor * 0.25 * environment(cap.normal);
      for (var li = 0u; li < u32(params.env.z); li++) {
        let light = lights[li];
        var l = -light.direction.xyz; var dist = INF; var fall = 1.0;
        if (light.position.w > 0.5) {
          let to = light.position.xyz - capWorld; dist = length(to); l = to / max(dist, 1e-6); fall = 1.0 / max(dist * dist, 1e-4);
        }
        let nol = max(dot(cap.normal, l), 0.0);
        if (nol > 0.0 && surface(capOrigin, l).t >= dist - 1e-4) {
          capLit += capColor * light.color.rgb * light.color.w * fall * nol;
        }
      }
      if (primaryPass && params.clipOutline.w > 0.0) {
        let pxWorld = 2.0 * params.up.w / f32(params.size.y) * select(1.0, cap.t, params.eye.w > 0.0);
        let epsEdge = max(pxWorld * params.clipOutline.w, max(1e-4, length(capWorld) * 1e-4));
        let cb = basis(cap.normal);
        let probeBack = max(epsEdge * 2.5, 1e-3);
        var isEdge = false;
        let offs = array<vec2f, 4>(vec2f(1.0, 0.0), vec2f(-1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, -1.0));
        for (var k = 0; k < 4; k++) {
          let pw = capWorld + (cb[0] * offs[k].x + cb[1] * offs[k].y) * epsEdge;
          let probeOrigin = pw + cap.normal * probeBack;
          var pMinT = probeBack + 1e-5;
          var pr = Hit(INF, 0xffffffffu, vec2f(0.0));
          for (var gs = 0; gs < 4; gs++) {
            let candP = closest(probeOrigin, -cap.normal, pMinT);
            if (candP.index == 0xffffffffu) { pr = candP; break; }
            let cpMat = u32(attrs[tris[candP.index].id].n0.w);
            if (materials[cpMat].params.w > 1.5) { pMinT = candP.t + max(1e-6, abs(candP.t) * 2e-7); continue; }
            pr = candP; break;
          }
          if (pr.index == 0xffffffffu) { isEdge = true; break; }
          let ptr = tris[pr.index];
          if (dot(cross(ptr.b - ptr.a, ptr.c - ptr.a), -cap.normal) <= 0.0) { isEdge = true; break; }
        }
        if (isEdge) { capLit = params.clipOutline.rgb * 1.15; }
      }
      radiance += throughput * capLit;
      break;
    }
    if (h.index == 0xffffffffu) {
      if (primaryPass) {
        let sc = traceShadowCatcher(o, d, id.xy, params.size.z);
        if (sc.a > 0.0) { radiance += throughput * sc.rgb; alpha += (1.0 - alpha) * sc.a; }
      } else {
        var envMis = 1.0;
        if (!prevWasDelta && params.clipMeta.z > 0u && abs(params.env.x) > 0.5) {
          envMis = misBalance(lastBrdfPdf, envImportancePdf(d));
        }
        var missEnv = environment(d);
        if (params.env.x < -0.5 && flatGlassKnee > 0.0 && prevWasDelta) {
          let missLum = max(dot(missEnv, vec3f(0.2126, 0.7152, 0.0722)), 1e-5);
          missEnv *= (flatGlassKnee / (missLum + flatGlassKnee));
        } else if (params.env.x < -0.5 && params.backdrop.w > 0.0 && hadGlassRefract && !hadGlassRefl && bounce == 0u) {
          let forwardAlign = dot(d, primaryDir);
          let backdropW = smoothstep(0.22, 0.78, forwardAlign) * params.backdrop.w;
          let upGrad = mix(0.84, 1.04, clamp(dot(d, params.upAxis.xyz) * 0.5 + 0.5, 0.0, 1.0));
          let studioBg = params.backdrop.rgb * upGrad;
          missEnv = mix(missEnv, max(missEnv, studioBg), backdropW);
        }
        var envContrib = throughput * missEnv * envMis;
        if (params.env.x < -0.5 && bounce >= 1u) { envContrib = min(envContrib, vec3f(10.0)); }
        radiance += envContrib;
      }
      break;
    }
    let tr = tris[h.index]; let attr = attrs[tr.id]; object = materials[u32(attr.n0.w)];
    let bary = vec3f(1.0 - h.uv.x - h.uv.y, h.uv);
    let world = o + d * h.t;
    let rawGn = safeRawGeoNormal(h.index, bary);
    let entering = dot(rawGn, d) < 0.0;
    var gn = select(-rawGn, rawGn, entering);
    let nRaw = attr.n0.xyz * bary.x + attr.n1.xyz * bary.y + attr.n2.xyz * bary.z;
    let nLen2 = dot(nRaw, nRaw);
    var n = select(gn, nRaw * inverseSqrt(max(nLen2, 1e-12)), nLen2 > 1e-12); if (dot(n, gn) < 0.0) { n = -n; }
    let rawBase = baseAt(h).rgb;
    if (object.params.w > 1.5) {
      if (ghostSteps < 2u) {
        let rimG = pow(1.0 - clamp(dot(n, -d), 0.0, 1.0), 2.2);
        let gCol = mix(vec3f(0.84, 0.87, 0.91), vec3f(0.98, 0.99, 1.0), rimG);
        let gA = clamp(object.color.a * (0.40 + 1.10 * rimG), 0.0, 0.65);
        radiance += throughput * gCol * gA;
        alpha += (1.0 - alpha) * gA;
        throughput *= (1.0 - gA);
        ghostSteps++;
      }
      let epsG = max(1e-6, max(max(abs(world.x), abs(world.y)), abs(world.z)) * 4e-7);
      o = world + d * epsG;
      if (max(max(throughput.x, throughput.y), throughput.z) < 0.01) { break; }
      continue;
    }
    if (primaryPass) { alpha = 1.0; }
    primaryPass = false;
    if (object.params.w > 0.5) { radiance += throughput * rawBase; break; }
    let emRgb = clamp(max(object.emissive.rgb, vec3f(0.0)), vec3f(0.0), vec3f(64.0));
    if (object.emissive.w > 0.0 && any(emRgb > vec3f(0.0))) {
      radiance += throughput * emRgb;
    } else if (object.params.z > 0.0) {
      radiance += throughput * rawBase * object.params.z;
    }
    let uv = attr.uv01.xy * bary.x + attr.uv01.zw * bary.y + attr.uv2.xy * bary.z;
    n = mappedNormal(h, n, uv);
    let matBevel = f32(u32(object.tex.w) >> 4u) * 0.001;
    let edgeBevel = select(params.upAxis.w, matBevel, matBevel > 0.0);
    if (bounce == 0u && edgeBevel > 0.0 && object.normalScale.z <= 0.0) {
      n = roundedEdgeNormal(world, gn, n, -d, u32(attr.n0.w), edgeBevel, false);
    }
    let mapFlags = u32(object.pbrMaps.w);
    var rough = object.params.y; var metal = object.params.x;
    if (object.pbrMaps.y > 0.0) { rough *= dataTexel(uv, i32(object.pbrMaps.y), (mapFlags >> 2u) & 3u).g; }
    if (object.pbrMaps.z > 0.0) { metal *= dataTexel(uv, i32(object.pbrMaps.z), (mapFlags >> 4u) & 3u).b; }
    let footprint = 2.0 * params.up.w / f32(params.size.y) * select(1.0, h.t, params.eye.w > 0.0);
    let localPt = meshPoint(world);
    var layer = finishLayer(localPt, n, clamp(rough, 0.04, 1.0), footprint);
    if ((u32(object.finish.x + 0.5) & 31u) == 14u && object.tex.z > 0.0) {
      let rW = meshAxes();
      let nlW = normalize(transpose(rW) * n);
      let sW = max(object.finish.y, 1e-6);
      let wmStrand = triplanarWireMeshOpen(localPt, nlW, sW, (footprint * 0.42) / sW, object.tex.z);
      let kW = object.finish.z;
      layer.albedoScale = mix(1.0, mix(1.06, 1.55, wmStrand.x), kW);
      layer.rough = clamp(clamp(rough, 0.04, 1.0) + mix(0.04, -0.08, wmStrand.x) * kW, 0.04, 1.0);
    }
    let base = rawBase * layer.albedoScale;
    metal = clamp(metal, 0.0, 1.0); let v = -d;
    let epsilon = max(1e-4, max(max(max(abs(world.x), abs(world.y)), abs(world.z)), abs(h.t)) * 4e-6);
    let transmission = clamp(object.normalScale.z, 0.0, 1.0) * (1.0 - metal);
    if (transmission > 0.0 && !entering) {
      let baseClamped = clamp(base, vec3f(0.002), vec3f(0.999));
      let sigmaA = -log(baseClamped);
      let baseAtten = max(params.env.w, 1e-3);
      let baseLum = dot(base, vec3f(0.2126, 0.7152, 0.0722));
      let baseMax = max(base.r, max(base.g, base.b));
      let baseMin = min(base.r, min(base.g, base.b));
      let baseSat = (baseMax - baseMin) / max(baseMax, 1e-4);
      let darkTint = (1.0 - smoothstep(0.01, 0.12, baseLum)) * (1.0 - smoothstep(0.35, 0.65, baseSat));
      let smoked = darkTint * (1.0 - smoothstep(0.90, 0.98, transmission));
      let attenDist = mix(baseAtten, min(baseAtten, max(h.t * 4.8, 2.4)), smoked);
      throughput *= exp(-sigmaA * (h.t / attenDist));
    }
    if (transmission > 0.0 && (transmission >= 0.5 || random() < transmission)) {
      let ior = clamp(object.normalScale.w, 1.0, 2.5);
      let eta = select(ior, 1.0 / ior, entering);
      var hVec = select(layer.n, halfSample(layer.n, layer.along, layer.rough * layer.rough, layer.aniso), layer.rough > 0.045);
      if (dot(hVec, v) < 0.0) { hVec = -hVec; }
      let cosI = clamp(dot(v, hVec), 0.0, 1.0);
      let sin2T = eta * eta * max(0.0, 1.0 - cosI * cosI);
      var fresnel = 1.0;
      var reflRgb = vec3f(1.0);
      if (sin2T < 1.0) {
        let cosT = sqrt(max(0.0, 1.0 - sin2T));
        let rs = (eta * cosI - cosT) / max(eta * cosI + cosT, 1e-6);
        let rp = (cosI - eta * cosT) / max(cosI + eta * cosT, 1e-6);
        fresnel = clamp(0.5 * (rs * rs + rp * rp), 0.0, 1.0);
        reflRgb = vec3f(fresnel);
        if (layer.film > 0.0) {
          let fClamped = clamp(layer.film, 0.0, 1.0);
          fresnel *= 1.0 - 0.82 * smoothstep(0.0, 0.55, fClamped);
          let airyR = thinFilmAiry(cosI, fClamped, ior);
          let airyPeak = max(max(airyR.r, airyR.g), max(airyR.b, 1e-4));
          let airyNorm = clamp(airyR / airyPeak, vec3f(0.30), vec3f(1.0));
          let filmChroma = smoothstep(0.38, 0.78, fClamped);
          reflRgb = mix(vec3f(fresnel) * airyNorm, airyR, filmChroma);
        }
      }
      let n0Len2 = dot(attr.n0.xyz, attr.n0.xyz);
      let n1Len2 = dot(attr.n1.xyz, attr.n1.xyz);
      let n2Len2 = dot(attr.n2.xyz, attr.n2.xyz);
      var isFlatGlass = false;
      if (transmission >= 0.5 && layer.rough < 0.08 && layer.film <= 0.01 && n0Len2 > 1e-12 && n1Len2 > 1e-12 && n2Len2 > 1e-12) {
        let n0u = attr.n0.xyz * inverseSqrt(n0Len2);
        let n1u = attr.n1.xyz * inverseSqrt(n1Len2);
        let n2u = attr.n2.xyz * inverseSqrt(n2Len2);
        isFlatGlass = dot(n0u, n1u) > 0.9999 && dot(n1u, n2u) > 0.9999;
      }
      if (sin2T < 1.0 && transmission >= 0.5 && layer.rough < 0.08) {
        var reflSplit = reflect(d, hVec);
        if (dot(gn, reflSplit) <= 0.0) { reflSplit = reflect(d, gn); }
        if (dot(gn, reflSplit) > 0.0 && surface(world + gn * epsilon, reflSplit).index == 0xffffffffu) {
          var envReflVal = environment(reflSplit);
          if (params.env.x < -0.5 && isFlatGlass) {
            let flatGrazing = pow(1.0 - cosI, 3.0);
            let envLum = max(dot(envReflVal, vec3f(0.2126, 0.7152, 0.0722)), 1e-5);
            let knee = mix(0.22, 3.2, flatGrazing);
            envReflVal *= mix(knee / (envLum + knee), 1.0, flatGrazing);
          }
          var glassEnv = throughput * reflRgb * envReflVal;
          if (params.env.x < -0.5) { glassEnv = min(glassEnv, vec3f(6.0)); }
          radiance += glassEnv;
          var refrSplit = refract(d, hVec, eta);
          if (dot(refrSplit, refrSplit) < 1e-12 || dot(gn, refrSplit) >= 0.0) { refrSplit = refract(d, gn, eta); }
          if (dot(refrSplit, refrSplit) < 1e-12) { break; }
          if (layer.film > 0.0) { throughput *= (vec3f(1.0) - reflRgb); }
          else { throughput *= (1.0 - fresnel); }
          o = world - gn * epsilon; d = normalize(refrSplit);
          hadGlassRefract = true;
          prevWasDelta = true;
          if (transSteps < 12u) { transSteps++; } else { bounce++; }
          if (bounce >= 4u) { let minSurv = select(0.05, 0.25, params.env.x < -0.5); let survive = clamp(max(max(throughput.x, throughput.y), throughput.z), minSurv, 0.95); if (random() > survive) { break; } throughput /= survive; }
          continue;
        }
      }
      let meanRefl = clamp((reflRgb.r + reflRgb.g + reflRgb.b) / 3.0, 0.0, 1.0);
      var didClearRefract = false;
      if (sin2T >= 1.0 || random() < meanRefl) {
        if (sin2T < 1.0 && meanRefl > 1e-5) { throughput *= reflRgb / meanRefl; }
        if (params.env.x < -0.5 && isFlatGlass && sin2T < 1.0) {
          let flatGrazing = pow(1.0 - cosI, 3.0);
          let knee = mix(0.22, 3.2, flatGrazing);
          flatGlassKnee = select(knee, min(flatGlassKnee, knee), flatGlassKnee > 0.0);
        }
        var refl = reflect(d, hVec);
        if (dot(gn, refl) <= 0.0) { refl = reflect(d, gn); }
        if (dot(gn, refl) <= 0.0) { break; }
        o = world + gn * epsilon; d = normalize(refl);
        hadGlassRefl = true;
      } else {
        if (meanRefl < 0.99999) { throughput *= (vec3f(1.0) - reflRgb) / (1.0 - meanRefl); }
        var refr = refract(d, hVec, eta);
        if (dot(refr, refr) < 1e-12 || dot(gn, refr) >= 0.0) { refr = refract(d, gn, eta); }
        if (dot(refr, refr) < 1e-12) { break; }
        o = world - gn * epsilon; d = normalize(refr);
        hadGlassRefract = true;
        didClearRefract = transmission >= 0.5 && layer.rough < 0.08;
      }
      prevWasDelta = true;
      if (didClearRefract && transSteps < 12u) { transSteps++; } else { bounce++; }
      if (bounce >= 2u) { let minSurv = select(0.05, 0.25, params.env.x < -0.5); let survive = clamp(max(max(throughput.x, throughput.y), throughput.z), minSurv, 0.95); if (random() > survive) { break; } throughput /= survive; }
      continue;
    }
    flatGlassKnee = 0.0;
    let tint = filmTint(max(dot(n, v), 0.0), layer.film, world);
    let origin = world + gn * epsilon;
    let isEmissiveHit = (object.emissive.w > 0.0 && any(emRgb > vec3f(0.0))) || object.params.z > 0.0;
    if (bounce == 0u && !isEmissiveHit) {
      let cavity = microCreviceOcc(origin, gn, 3.6);
      if (cavity > 0.0) { throughput *= mix(1.0, 0.18, cavity); }
    }
    let w = weights(metal, layer.coat);
    let own = object;
    for (var li = 0u; li < u32(params.env.z); li++) {
      let light = lights[li]; var l = -light.direction.xyz; var distance = INF; var fall = 1.0;
      if (light.position.w > 0.5) {
        let to = light.position.xyz - world; distance = length(to); l = to / max(distance, 1e-6); fall = 1.0 / max(distance * distance, 1e-4);
        if (light.direction.w > 0.0) { let q = clamp(1.0 - pow(distance / light.direction.w, 4.0), 0.0, 1.0); fall *= q * q; }
        if (light.position.w > 1.5) { fall *= smoothstep(light.cone.y, light.cone.x, dot(-l, light.direction.xyz)); }
      }
      var shadowTrans = vec3f(0.0);
      if (dot(gn, l) > 0.0) {
        if (light.position.w > 0.5 && light.cone.z > 0.0) {
          let shadow = diskShadowRay(l, light.position.xyz - origin, light.cone.z);
          if (shadow.w > 0.0 && dot(gn, shadow.xyz) > 0.0) {
            shadowTrans = shadowTransmittance(origin, shadow.xyz, max(shadow.w - epsilon, 0.0));
          }
        } else {
          shadowTrans = shadowTransmittance(origin, l, max(distance - epsilon, 0.0));
        }
      }
      if (any(shadowTrans > vec3f(0.0))) {
        object = own;
        radiance += throughput * shadowTrans * brdfLayered(v, l, base, metal, layer.rough * layer.rough, layer, tint) * light.color.rgb * light.color.w * fall * PI;
      }
      object = own;
    }
    if (params.clipMeta.z > 0u && abs(params.env.x) > 0.5) {
      let es = sampleEnvImportance();
      if (es.pdf > 1e-8 && dot(gn, es.dir) > 0.0) {
        let envTrans = shadowTransmittance(origin, es.dir, INF);
        if (any(envTrans > vec3f(0.0))) {
          object = own;
          let brdfPdf = pdf(v, es.dir, layer, w);
          let misW = misBalance(es.pdf, brdfPdf);
          var envNee = throughput * envTrans * brdfLayered(v, es.dir, base, metal, layer.rough * layer.rough, layer, tint) * es.radiance * (misW / es.pdf);
          if (params.env.x < -0.5) { envNee = min(envNee, vec3f(8.0)); }
          radiance += envNee;
        }
      }
      object = own;
    }
    let pick = random();
    var next: vec3f;
    if (pick < w.x) { let r = sqrt(random()); let phi = random() * 2.0 * PI; next = basis(layer.n) * vec3f(r * cos(phi), r * sin(phi), sqrt(max(0.0, 1.0 - r * r))); }
    else if (pick < w.x + w.y) { next = reflect(d, halfSample(layer.n, layer.along, layer.rough * layer.rough, layer.aniso)); }
    else { next = reflect(d, halfSample(layer.coatN, vec3f(0.0), layer.coatRough * layer.coatRough, 0.0)); }
    if (dot(gn, next) <= 0.0) { break; }
    let probability = pdf(v, next, layer, w); if (probability <= 1e-10) { break; }
    lastBrdfPdf = probability;
    prevWasDelta = false;
    throughput *= brdfLayered(v, next, base, metal, layer.rough * layer.rough, layer, tint) / probability;
    if (bounce >= 2u) { let minSurv = select(0.05, 0.25, params.env.x < -0.5); let survive = clamp(max(max(throughput.x, throughput.y), throughput.z), minSurv, 0.95); if (random() > survive) { break; } throughput /= survive; }
    o = origin; d = normalize(next);
    bounce++;
  }
  
  if (params.env.x < -0.5) {
    let peak = max(radiance.r, max(radiance.g, radiance.b));
    if (peak > 12.0) { radiance *= 12.0 / peak; }
  }
  let sample = vec4f(radiance, alpha);
  let previous = accumulation[index]; accumulation[index] = previous + (sample - previous) / f32(params.size.z + 1u);
}
`;
export const pathTraceWGSL = BVH_WGSL + hitWGSL + dataWGSL + materialLayerWGSL;
// Multi-pass À-Trous wavelet denoiser (5x5 B3-spline kernel, step sizes 1, 2, 4 -> 17x17 receptive field).
export const pathTraceAtrousWGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> src: array<vec4f>;
@group(0) @binding(1) var<storage, read> guides: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4f>;
@group(0) @binding(3) var<uniform> atrous: vec4u;
@group(0) @binding(4) var guideAlbedo: texture_2d<f32>;
const K = array<f32, 5>(0.0625, 0.25, 0.375, 0.25, 0.0625);
@compute @workgroup_size(8, 8) fn denoise(@builtin(global_invocation_id) id: vec3u) {
  let size = atrous.xy;
  if (any(id.xy >= size)) { return; }
  let index = id.y * size.x + id.x;
  let center = src[index];
  let guide = guides[index];
  if (guide.w <= 0.0 || center.a <= 0.99) {
    dst[index] = center;
    return;
  }
  let guideA = textureLoad(guideAlbedo, vec2i(id.xy), 0);
  let isFinish = guideA.a > 0.75;
  let isGlassBack = guideA.a > 0.25 && !isFinish;
  let step = i32(atrous.z);
  if (isFinish && step >= 2) {
    dst[index] = center;
    return;
  }
  let samples = max(f32(atrous.w), 1.0);
  let centerAlb = max(guideA.rgb * guideA.rgb, vec3f(0.03));
  let centerFilt = select(center.rgb, center.rgb / centerAlb, isFinish);
  let colorSigma = select(
    (0.38 + 0.85 * length(center.rgb)) / sqrt(max(samples * 0.25, 1.0)),
    (0.12 + 0.55 * length(centerFilt)) / sqrt(max(samples * 0.25, 1.0)),
    isFinish,
  );
  let albedoSigma = select(0.08, 0.025, isFinish);
  let effAlbSigma = select(albedoSigma, 0.025, isGlassBack);
  let normalPow = select(14.0, 64.0, isFinish);
  let depthSigma = max(guide.w * 0.01 * f32(step), 1e-6);
  var sum = vec3f(0.0);
  var weight = 0.0;
  for (var dy = -2; dy <= 2; dy++) {
    let ky = K[dy + 2];
    for (var dx = -2; dx <= 2; dx++) {
      let p = vec2i(id.xy) + vec2i(dx * step, dy * step);
      if (any(p < vec2i(0)) || any(p >= vec2i(size))) { continue; }
      let k = u32(p.y) * size.x + u32(p.x);
      let g = guides[k];
      let c = src[k];
      if (g.w <= 0.0 || c.a <= 0.99) { continue; }
      let ga = textureLoad(guideAlbedo, p, 0);
      if (abs(ga.a - guideA.a) > 0.25) { continue; }
      let cAlb = max(ga.rgb * ga.rgb, vec3f(0.03));
      let cFilt = select(c.rgb, c.rgb / cAlb, isFinish);
      let spatial = K[dx + 2] * ky;
      let normal = pow(max(dot(g.xyz, guide.xyz), 0.0), normalPow);
      let depth = exp(-abs(g.w - guide.w) / depthSigma);
      let albedo = exp(-length(ga.rgb - guideA.rgb) / effAlbSigma);
      let color = exp(-length(cFilt - centerFilt) / max(colorSigma, 1e-4));
      let w = spatial * normal * depth * albedo * color;
      sum += cFilt * w;
      weight += w;
    }
  }
  let resolved = select(centerFilt, sum / weight, weight > 1e-8);
  let outRgb = select(resolved, resolved * centerAlb, isFinish);
  dst[index] = vec4f(outRgb, center.a);
}
`;
// Thresholded half-resolution HDR bloom extraction (soft knee, strictly zero below threshold - knee).
export const pathTraceBloomExtractWGSL = /* wgsl */ `
struct BloomParams { srcSize: vec2u, dstSize: vec2u, threshold: f32, knee: f32, exposure: f32, pad: f32 }
@group(0) @binding(0) var<storage, read> src: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> dst: array<vec4f>;
@group(0) @binding(2) var<uniform> bp: BloomParams;
fn sanitizeHdr(c: vec3f) -> vec3f {
  let ok = (c == c) & (c >= vec3f(0.0)) & (c < vec3f(1e30));
  return min(select(vec3f(0.0), c, ok), vec3f(1e4));
}
fn bloomBright(c: vec3f) -> vec3f {
  let cSafe = sanitizeHdr(c);
  let b = max(cSafe.r, max(cSafe.g, cSafe.b));
  let soft = clamp(b - bp.threshold + bp.knee, 0.0, 2.0 * bp.knee);
  let w = max(soft * soft / (4.0 * bp.knee + 1e-5), b - bp.threshold) / max(b, 1e-5);
  return min(cSafe * max(w, 0.0), vec3f(12.0));
}
@compute @workgroup_size(8, 8) fn extract(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= bp.dstSize)) { return; }
  let base = id.xy * 2u;
  var sum = vec3f(0.0);
  for (var dy = 0u; dy < 2u; dy++) {
    for (var dx = 0u; dx < 2u; dx++) {
      let p = min(base + vec2u(dx, dy), bp.srcSize - 1u);
      let s = src[p.y * bp.srcSize.x + p.x];
      let c = select(vec3f(0.0), sanitizeHdr(s.rgb / s.a * bp.exposure), s.a > 1e-8);
      sum += c;
    }
  }
  dst[id.y * bp.dstSize.x + id.x] = vec4f(bloomBright(sum * 0.25), 1.0);
}
`;
// 9-tap separable normalized Gaussian blur for multi-scale optical emissive halo.
export const pathTraceBloomBlurWGSL = /* wgsl */ `
struct BlurParams { size: vec2u, dir: vec2i }
@group(0) @binding(0) var<storage, read> src: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> dst: array<vec4f>;
@group(0) @binding(2) var<uniform> bp: BlurParams;
const BW = array<f32, 5>(0.227027, 0.194595, 0.121622, 0.054054, 0.016216);
fn loadTap(p: vec2i, size: vec2i) -> vec3f {
  let c = clamp(p, vec2i(0), size - 1);
  return src[u32(c.y) * u32(size.x) + u32(c.x)].rgb;
}
@compute @workgroup_size(8, 8) fn blur(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= bp.size)) { return; }
  let size = vec2i(bp.size);
  let p = vec2i(id.xy);
  var sum = loadTap(p, size) * BW[0];
  for (var i = 1; i <= 4; i++) {
    let off = bp.dir * i;
    sum += (loadTap(p + off, size) + loadTap(p - off, size)) * BW[i];
  }
  dst[id.y * bp.size.x + id.x] = vec4f(sum, 1.0);
}
`;
export const pathTraceDisplayWGSL = outputStructWGSL + outputColorWGSL + /* wgsl */ `
@group(0) @binding(0) var<storage, read> accumulation: array<vec4f>;
@group(0) @binding(1) var<uniform> output: Output;
@group(0) @binding(2) var imageOut: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(3) var<storage, read> bloomTight: array<vec4f>;
@group(0) @binding(4) var<storage, read> bloomWide: array<vec4f>;
@group(0) @binding(5) var<uniform> bloomMeta: vec4u;
fn sampleBloomTight(uv: vec2f, size: vec2u) -> vec3f {
  let s = vec2i(size);
  let p = uv * vec2f(size) - 0.5;
  let a = vec2i(floor(p));
  let f = fract(p);
  let p00 = clamp(a, vec2i(0), s - 1);
  let p10 = clamp(a + vec2i(1, 0), vec2i(0), s - 1);
  let p01 = clamp(a + vec2i(0, 1), vec2i(0), s - 1);
  let p11 = clamp(a + vec2i(1, 1), vec2i(0), s - 1);
  let w = size.x;
  let c00 = bloomTight[u32(p00.y) * w + u32(p00.x)].rgb;
  let c10 = bloomTight[u32(p10.y) * w + u32(p10.x)].rgb;
  let c01 = bloomTight[u32(p01.y) * w + u32(p01.x)].rgb;
  let c11 = bloomTight[u32(p11.y) * w + u32(p11.x)].rgb;
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}
fn sampleBloomWide(uv: vec2f, size: vec2u) -> vec3f {
  let s = vec2i(size);
  let p = uv * vec2f(size) - 0.5;
  let a = vec2i(floor(p));
  let f = fract(p);
  let p00 = clamp(a, vec2i(0), s - 1);
  let p10 = clamp(a + vec2i(1, 0), vec2i(0), s - 1);
  let p01 = clamp(a + vec2i(0, 1), vec2i(0), s - 1);
  let p11 = clamp(a + vec2i(1, 1), vec2i(0), s - 1);
  let w = size.x;
  let c00 = bloomWide[u32(p00.y) * w + u32(p00.x)].rgb;
  let c10 = bloomWide[u32(p10.y) * w + u32(p10.x)].rgb;
  let c01 = bloomWide[u32(p01.y) * w + u32(p01.x)].rgb;
  let c11 = bloomWide[u32(p11.y) * w + u32(p11.x)].rgb;
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}
@compute @workgroup_size(8, 8) fn display(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(imageOut); if (any(id.xy >= size)) { return; }
  let index = id.y * size.x + id.x; let s = accumulation[index];
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  var glow = vec3f(0.0);
  if (output.bloom.x > 0.0 && bloomMeta.x > 0u && bloomMeta.y > 0u) {
    glow = (sampleBloomTight(uv, bloomMeta.xy) * 0.55 + sampleBloomWide(uv, bloomMeta.xy) * 0.45) * output.bloom.x;
  }
  var rgb = vec3f(0.0);
  if (s.a > 1e-8) { rgb = s.rgb / s.a * output.exposure + glow; }
  if (output.toneMapping == 1u) { rgb = aces(rgb); } else if (output.toneMapping == 2u) { rgb = agx(rgb); }
  var bg = mix(output.top, output.bottom, uv.y);
  if (s.a < 1.0 && output.bloom.x > 0.0) {
    var g = glow * (1.0 - s.a);
    if (output.toneMapping == 1u) { g = aces(g); } else if (output.toneMapping == 2u) { g = agx(g) - agx(vec3f(0.0)); }
    bg = vec4f(encode(decode(bg.rgb) + max(g, vec3f(0.0))), max(bg.a, clamp(max(g.r, max(g.g, g.b)), 0.0, 1.0)));
  }
  let alpha = s.a + bg.a * (1.0 - s.a);
  let composite = encode(rgb) * s.a + bg.rgb * bg.a * (1.0 - s.a);
  var color = vec3f(0.0); if (alpha > 1e-8) { color = grade(composite / alpha, uv, vec2f(size)); }
  textureStore(imageOut, vec2i(id.xy), vec4f(color, alpha));
}
`;
// Direct fullscreen-triangle canvas blit shader (zero CPU readback pipelining, #1547).
export const pathTraceBlitWGSL = /* wgsl */ `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;
struct VsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) vid: u32) -> VsOut {
  var positions = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var uvs = array<vec2f, 3>(vec2f(0.0, 1.0), vec2f(2.0, 1.0), vec2f(0.0, -1.0));
  return VsOut(vec4f(positions[vid], 0.0, 1.0), uvs[vid]);
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  return textureSample(srcTex, srcSampler, in.uv);
}
`;
