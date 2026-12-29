import { outputStructWGSL, outputColorWGSL } from './output-color.js';
// The viewer's WGSL: output (R2c: shaders.ts split by program, shaders.ts the facade).

/**
 * The output pass: ambient occlusion from the depth buffer, exposure and tone mapping (ACES or AgX) of the
 * (premultiplied, linear) scene, the background behind it (solid or a vertical gradient, sRGB), grading and a vignette
 * over both (G15d.1), selection outlines and sRGB encoding for the canvas.
 */
export const MAX_OUTLINES = 8;
export const OUTPUT_BYTES = 16 + MAX_OUTLINES * 16 + 32 + 64 + 16 + 16 + 96 + 80 + 16 + 16;
export const outputWGSL = (multisampled: boolean): string => /* wgsl */ `
` + outputStructWGSL + /* wgsl */ `
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var<uniform> output: Output;
@group(0) @binding(2) var mask: texture_2d<u32>;
@group(0) @binding(3) var depth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
// G15d.2: the bloom chain's top level (half the canvas; a black texel without bloom) and its sampler.
@group(0) @binding(4) var bloomTex: texture_2d<f32>;
@group(0) @binding(5) var bloomSampler: sampler;
@group(0) @binding(6) var focusTex: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
` + outputColorWGSL + /* wgsl */ `
fn depthAt(p: vec2i) -> f32 {
  let size = vec2i(textureDimensions(depth));
  return textureLoad(depth, clamp(p, vec2i(0), size - 1), 0);
}
/** View-space position of a pixel at a depth. */
fn viewAt(p: vec2i, d: f32) -> vec3f {
  let size = vec2f(textureDimensions(depth));
  let ndc = vec2f((f32(p.x) + 0.5) / size.x * 2.0 - 1.0, 1.0 - (f32(p.y) + 0.5) / size.y * 2.0);
  let v = output.invProj * vec4f(ndc, d, 1.0);
  return v.xyz / v.w;
}
fn viewNormalAt(p: vec2i, P: vec3f) -> vec3f {
  // The normal from the nearer neighbour on each axis (no smearing across silhouettes).
  let r = viewAt(p + vec2i(1, 0), depthAt(p + vec2i(1, 0))) - P;
  let l = P - viewAt(p - vec2i(1, 0), depthAt(p - vec2i(1, 0)));
  let u = viewAt(p + vec2i(0, 1), depthAt(p + vec2i(0, 1))) - P;
  let w = P - viewAt(p - vec2i(0, 1), depthAt(p - vec2i(0, 1)));
  let dx = select(l, r, dot(r, r) < dot(l, l));
  let dy = select(w, u, dot(u, u) < dot(w, w));
  let c = cross(dx, dy);
  if (dot(c, c) <= 1e-20) { return vec3f(0.0, 0.0, 1.0); }
  var n = normalize(c);
  if (dot(n, -P) < 0.0) { n = -n; }
  return n;
}
/** Share of ambient light reaching a pixel: samples on a disc around it, against the normal from depth. */
fn microCreviceDepthAo(p: vec2i, P: vec3f, n: vec3f, maxDepth: f32, maxPx: f32) -> f32 {
  let dirs = array<vec2i, 4>(vec2i(1, 0), vec2i(0, 1), vec2i(1, 1), vec2i(1, -1));
  let radii = array<i32, 4>(2, 4, 7, 10);
  var best = 0.0;
  for (var ri = 0; ri < 4; ri++) {
    let r = radii[ri];
    if (f32(r) > maxPx) { continue; }
    for (var di = 0; di < 4; di++) {
      let off = dirs[di] * r;
      let dp = depthAt(p + off);
      let dn = depthAt(p - off);
      if (dp <= 0.0 || dn <= 0.0) { continue; }
      let vp = viewAt(p + off, dp) - P;
      let vn = viewAt(p - off, dn) - P;
      let lp = length(vp);
      let ln = length(vn);
      if (lp < 1e-5 || ln < 1e-5) { continue; }
      let hp = dot(n, vp);
      let hn = dot(n, vn);
      if (hp > 0.06 && hn > 0.06 && hp < maxDepth && hn < maxDepth) {
        let sp = smoothstep(0.08, 0.42, hp / lp) * (1.0 - smoothstep(maxDepth * 0.65, maxDepth, hp));
        let sn = smoothstep(0.08, 0.42, hn / ln) * (1.0 - smoothstep(maxDepth * 0.65, maxDepth, hn));
        best = max(best, min(sp, sn));
      }
    }
  }
  return clamp(best, 0.0, 1.0);
}
fn occlusion(p: vec2i, d: f32) -> f32 {
  let P = viewAt(p, d);
  let n = viewNormalAt(p, P);
  let radius = output.ao.x;
  let px = select(output.ao.z * radius / max(-P.z, 1e-6), output.ao.z * radius, output.ao.w < 0.0);
  if (px < 1.0) { return 1.0; }
  let crevice = microCreviceDepthAo(p, P, n, max(2.5, radius * 0.8), max(3.0, min(px * 0.65, 12.0)));
  let creviceAo = 1.0 - crevice * min(0.76, output.ao.y * 1.35);
  // Interleaved gradient noise turns the sample spiral per pixel.
  let turn = fract(52.9829189 * fract(0.06711056 * f32(p.x) + 0.00583715 * f32(p.y))) * 6.2831853;
  if (output.contactK.z > 0.5) {
    // Product mode: dual-ring crevice + macro AO to deepen hip drums, bezels, fins, and pocket seams.
    var occTight = 0.0;
    var occWide = 0.0;
    let tightR = radius * 0.32;
    let tightPx = min(px * 0.32, 14.0);
    let widePx = min(px, 64.0);
    let M = 8;
    for (var i = 0; i < M; i++) {
      let a = f32(i) * 2.39996 + turn;
      let t = sqrt((f32(i) + 0.5) / f32(M));
      let qt = p + vec2i(i32(round(cos(a) * t * tightPx)), i32(round(sin(a) * t * tightPx)));
      let dqt = depthAt(qt);
      if (dqt > 0.0) {
        let vt = viewAt(qt, dqt) - P;
        let lvt = length(vt);
        if (lvt > 1e-6) {
          occTight += max(0.0, dot(n, vt / lvt) - 0.14) * smoothstep(0.0, 1.0, tightR / max(lvt, tightR * 0.2));
        }
      }
      let aw = a + 0.3927;
      let qw = p + vec2i(i32(round(cos(aw) * t * widePx)), i32(round(sin(aw) * t * widePx)));
      let dqw = depthAt(qw);
      if (dqw > 0.0) {
        let vw = viewAt(qw, dqw) - P;
        let lvw = length(vw);
        if (lvw > 1e-6) {
          occWide += max(0.0, dot(n, vw / lvw) - 0.14) * smoothstep(0.0, 1.0, radius / max(lvw, radius * 0.15));
        }
      }
    }
    let occProduct = (occTight * 0.45 + occWide * 0.58) / f32(M);
    return min(clamp(1.0 - output.ao.y * occProduct, 0.26, 1.0), creviceAo);
  }
  var occ = 0.0;
  let N = 12;
  for (var i = 0; i < N; i++) {
    let a = f32(i) * 2.39996 + turn;
    let k = sqrt((f32(i) + 0.5) / f32(N)) * min(px, 64.0);
    let q = p + vec2i(i32(round(cos(a) * k)), i32(round(sin(a) * k)));
    let dq = depthAt(q);
    if (dq <= 0.0) { continue; }
    let v = viewAt(q, dq) - P;
    let lv = length(v);
    if (lv < 1e-6) { continue; }
    // Full weight within the radius, fading beyond it (no dark halos from far surfaces).
    occ += max(0.0, dot(n, v / lv) - 0.15) * smoothstep(0.0, 1.0, radius / lv);
  }
  return min(clamp(1.0 - output.ao.y * occ / f32(N), 0.0, 1.0), creviceAo);
}
/** G15b: the share of direct light a pixel keeps along a short ray toward the light through the depth buffer — 0.0 to 1.0. */
fn contactShadow(p: vec2i, d: f32) -> f32 {
  let P = viewAt(p, d);
  var facingScale = 1.0;
  var selfBias = 1e-4;
  if (output.contactK.z > 0.5) {
    // Avoid self-shadow stipple on faces turned away from the key light in product studio renders.
    let vn = viewNormalAt(p, P);
    facingScale = smoothstep(0.06, 0.28, dot(vn, output.contact.xyz));
    if (facingScale <= 0.001) { return 1.0; }
    selfBias = 3.0e-3;
  }
  let size = vec2f(textureDimensions(depth));
  let jitter = fract(52.9829189 * fract(0.06711056 * f32(p.x) + 0.00583715 * f32(p.y)));
  let N = 14;
  for (var i = 0; i < N; i++) {
    let Q = P + output.contact.xyz * output.contact.w * (f32(i) + jitter + 0.5) / f32(N);
    let c = output.proj * vec4f(Q, 1.0);
    let ndc = c.xy / c.w;
    if (any(abs(ndc) > vec2f(1.0))) { break; }
    let q = vec2i(vec2f((ndc.x * 0.5 + 0.5) * size.x, (0.5 - ndc.y * 0.5) * size.y));
    if (all(q == p)) { continue; }
    let dq = depthAt(q);
    if (dq <= 0.0) { continue; }
    // (A surface in front of the ray's point there, by less than a blocker's thickness: the light is blocked.)
    let s = viewAt(q, dq).z - Q.z;
    if (s > selfBias * output.contact.w && s < output.contactK.y) {
      // (Weaker toward the ray's end, so its reach shows as a soft fall-off.)
      return 1.0 - output.contactK.x * facingScale * (1.0 - f32(i) / f32(N));
    }
  }
  return 1.0;
}
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let p = vec2i(at.xy);
  var s = textureLoad(scene, p, 0);
  if (output.focus.y > 0.0) {
    let d = depthAt(p);
    var radius = output.focus.y;
    if (d > 0.0) { radius *= clamp(abs(1.0 - output.focus.x / max(-viewAt(p, d).z, 1e-6)), 0.0, 1.0); }
    let blurred = textureSampleLevel(focusTex, bloomSampler, at.xy / vec2f(textureDimensions(scene)), 0.0);
    s = mix(s, blurred, smoothstep(0.0, 1.0, radius));
  } else if (output.focus.z > 0.0) {
    let d = depthAt(p);
    if (d > 0.0) {
      let focusDist = max(output.focus.x, 1e-3);
      let dofAperture = output.focus.z;
      let maxBlurPx = clamp(output.focus.w, 0.0, 24.0);
      let centerZ = max(-viewAt(p, d).z, 1e-6);
      let centerCoc = clamp(abs(centerZ - focusDist) / focusDist * dofAperture, 0.0, maxBlurPx);
      if (centerCoc > 0.25) {
        var sum = s;
        var wSum = 1.0;
        let maxCoord = vec2i(textureDimensions(scene)) - 1;
        let turn = fract(52.9829189 * fract(0.06711056 * f32(p.x) + 0.00583715 * f32(p.y))) * 6.2831853;
        for (var i = 0; i < 12; i++) {
          let r = sqrt((f32(i) + 0.5) / 12.0) * centerCoc;
          let angle = f32(i) * 2.39996323 + turn;
          let q = clamp(p + vec2i(i32(round(cos(angle) * r)), i32(round(sin(angle) * r))), vec2i(0), maxCoord);
          let dq = depthAt(q);
          var w = 1.0;
          if (dq > 0.0) {
            let otherZ = max(-viewAt(q, dq).z, 1e-6);
            let otherCoc = clamp(abs(otherZ - focusDist) / focusDist * dofAperture, 0.0, maxBlurPx);
            // Depth-weighted gather prevents sharp foreground silhouettes from bleeding into blurred background.
            if (otherZ < centerZ) {
              w = smoothstep(0.0, 1.0, (otherCoc - r + 1.0) * 0.5);
            } else {
              w = smoothstep(0.0, 1.0, (otherCoc + 0.5) / max(r, 0.5));
            }
          }
          sum += textureLoad(scene, q, 0) * w;
          wSum += w;
        }
        s = sum / max(wSum, 1e-6);
      }
    }
  }
  let size = vec2f(textureDimensions(scene));
  // The background (sRGB, straight alpha) under the scene.
  let bg = mix(output.top, output.bottom, at.y / size.y);
  var c = bg.rgb;
  var a = bg.a;
  // (The bloom's light here, exposed: in the scene's light before its tone map; over the background, tone-mapped onto it.)
  var glow = vec3f(0.0);
  if (output.bloom.x > 0.0) { glow = textureSampleLevel(bloomTex, bloomSampler, at.xy / size, 0.0).rgb * output.bloom.x * output.exposure; }
  if (s.a < 1.0 && output.bloom.x > 0.0) {
    var g = glow * (1.0 - s.a);
    if (output.toneMapping == 1u) { g = aces(g); } else if (output.toneMapping == 2u) { g = agx(g) - agx(vec3f(0.0)); }
    c = encode(decode(c) + max(g, vec3f(0.0)));
    a = max(a, clamp(max(g.r, max(g.g, g.b)), 0.0, 1.0));
  }
  if (s.a > 0.0) {
    var lin = s.rgb / s.a * output.exposure + glow;
    let d = depthAt(p);
    if (output.ao.y > 0.0 && d > 0.0) { lin *= occlusion(p, d); }
    if (output.contactK.x > 0.0 && d > 0.0) { lin *= contactShadow(p, d); }
    if (output.toneMapping == 1u) { lin = aces(lin); } else if (output.toneMapping == 2u) { lin = agx(lin); }
    // Scene over background, in sRGB (the background colours are given in sRGB).
    let e = encode(lin);
    c = mix(c * a, e, s.a);
    a = s.a + a * (1.0 - s.a);
    c = select(vec3f(0.0), c / a, a > 0.0);
  }
  if ((output.gamma.w > 0.0 || output.vignette.x > 0.0) && a > 0.0) { c = grade(c, at.xy / size, size); }
  let fp = vec2f(f32(p.x), f32(p.y));
  if (output.outlines > 0u && all(fp >= output.outlineRect.xy) && all(fp <= output.outlineRect.zw)) {
    // Outside an outlined region, within the outline width of it: full colour, fading over the last pixel.
    // (Only near the outlined meshes: elsewhere no mask pixel is within reach, the search would find none.)
    let here = textureLoad(mask, p, 0).r;
    let msize = vec2i(textureDimensions(mask));
    let r = i32(ceil(output.outlineWidth + 0.5));
    var nearest = 1e9;
    var which = 0u;
    for (var dy = -r; dy <= r; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        let dd = length(vec2f(f32(dx), f32(dy)));
        if (dd >= nearest) { continue; }
        let q = clamp(p + vec2i(dx, dy), vec2i(0), msize - 1);
        let m = textureLoad(mask, q, 0).r;
        if (m != 0u && m != here) { nearest = dd; which = m; }
      }
    }
    if (which != 0u) {
      let o = output.colors[which - 1u];
      // (Outline colours are sRGB already.)
      let k = clamp(output.outlineWidth + 0.5 - nearest, 0.0, 1.0) * o.a;
      c = mix(c, o.rgb, k);
      a = max(a, k);
    }
  }
  // (c is sRGB, not premultiplied; the canvas takes premultiplied alpha.)
  return vec4f(c * a, a);
}
`;
