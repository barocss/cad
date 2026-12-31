// G15a material evaluation shared by the raster surface and the G15c path tracer.
// The caller provides PI, ggx, smith, schlick and its per-hit object (model and finish vectors).
export const materialLayerWGSL = /* wgsl */ `
struct Layer { n: vec3f, rough: f32, along: vec3f, aniso: f32, coatN: vec3f, coat: f32, coatRough: f32, film: f32, albedoScale: f32, specOcc: f32 }
fn plainLayer(n: vec3f, rough: f32) -> Layer { return Layer(n, rough, vec3f(0.0), 0.0, n, 0.0, 0.0, 0.0, 1.0, 1.0); }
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
fn vnoise(q: vec3f) -> f32 {
  let i = vec3i(floor(q));
  let f = fract(q);
  let u = f * f * (3.0 - 2.0 * f);
  let x0 = mix(mix(hash3(i), hash3(i + vec3i(1, 0, 0)), u.x), mix(hash3(i + vec3i(0, 1, 0)), hash3(i + vec3i(1, 1, 0)), u.x), u.y);
  let x1 = mix(mix(hash3(i + vec3i(0, 0, 1)), hash3(i + vec3i(1, 0, 1)), u.x), mix(hash3(i + vec3i(0, 1, 1)), hash3(i + vec3i(1, 1, 1)), u.x), u.y);
  return mix(x0, x1, u.z);
}
fn band(f: f32, fp: f32) -> f32 { return 1.0 - smoothstep(0.3, 0.8, fp * f); }
fn fbm(q: vec3f, octaves: i32, fp: f32) -> f32 {
  var s = 0.0;
  var a = 0.5;
  var f = 1.0;
  var p = q;
  for (var i = 0; i < octaves; i++) { s += a * vnoise(p) * band(f, fp); p = p * 2.03 + vec3f(17.1, 3.7, 9.2); a *= 0.5; f *= 2.03; }
  return s;
}
fn crossAxis(a: vec3f) -> vec3f { return normalize(select(cross(a, vec3f(1.0, 0.0, 0.0)), cross(a, vec3f(0.0, 1.0, 0.0)), abs(a.x) > 0.7)); }
fn carbonDrapeU(a: vec3f) -> vec3f {
  let refV = select(select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(a.z) > 0.7), vec3f(0.0, 1.0, 0.0), abs(a.x) > 0.7);
  return normalize(refV - a * dot(refV, a));
}
fn triplanarWeights(nl: vec3f) -> vec3f {
  let nl2 = nl * nl;
  let w = nl2 * nl2 * nl2;
  return w / max(w.x + w.y + w.z, 1e-6);
}
fn twillPlane(uv: vec2f, fp: f32) -> vec4f {
  let cell = vec2i(floor(uv));
  let f = fract(uv);
  let parity = (cell.x + cell.y) & 3;
  let isWarp = select(0.0, 1.0, parity < 2);
  let alongCoord = select(f.y, f.x, parity < 2);
  let acrossCoord = select(f.x, f.y, parity < 2);
  let sAcross = sin(PI * clamp(acrossCoord, 0.0, 1.0));
  let arch = sAcross * sAcross;
  let swell = 0.65 + 0.35 * sin(PI * clamp(alongCoord, 0.0, 1.0));
  let strand = 0.5 + 0.5 * sin(6.2831853 * acrossCoord * 5.0);
  let seamX = smoothstep(0.0, 0.14, min(f.x, 1.0 - f.x));
  let seamY = smoothstep(0.0, 0.14, min(f.y, 1.0 - f.y));
  let edge = seamX * seamY;
  let fineFade = band(3.0, fp);
  let cellFade = band(1.0, fp);
  let rawH = clamp((0.24 + 0.76 * arch * swell + (strand - 0.5) * 0.08 * fineFade) * (0.72 + 0.28 * edge), 0.0, 1.0);
  let rawShade = clamp(mix(0.76, 1.15, isWarp) * (0.88 + 0.16 * swell) * (0.90 + 0.10 * edge) + (strand - 0.5) * 0.06 * fineFade, 0.72, 1.18);
  return vec4f(mix(0.55, rawH, cellFade), mix(0.95, rawShade, cellFade), mix(0.5, isWarp, cellFade), mix(0.85, edge, cellFade));
}
fn triplanarCarbon(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32) -> vec4f {
  let u = carbonDrapeU(a);
  let v = cross(a, u);
  let q = vec3f(dot(p, u), dot(p, v), dot(p, a)) / s;
  let nF = vec3f(dot(nl, u), dot(nl, v), dot(nl, a));
  let az = abs(nF.z);
  let tD = clamp((az - 0.14) / 0.28, 0.0, 1.0);
  let wDrape = tD * tD * tD * (tD * (tD * 6.0 - 15.0) + 10.0);
  let cTop = twillPlane(q.xy, fp / max(az, 0.25));
  if (wDrape >= 0.9999) { return cTop; }
  let sX = select(1.0, -1.0, nF.x < 0.0);
  let sY = select(1.0, -1.0, nF.y < 0.0);
  let ax2 = nF.x * nF.x;
  let ay2 = nF.y * nF.y;
  let wx = ax2 * ax2 * ax2;
  let wy = ay2 * ay2 * ay2;
  let wSum = max(wx + wy, 1e-6);
  let cX = twillPlane(vec2f(-sX * q.z, q.y), fp / max(abs(nF.x), 0.25));
  let cY = twillPlane(vec2f(q.x, -sY * q.z), fp / max(abs(nF.y), 0.25));
  let cWall = (cX * wx + cY * wy) / wSum;
  return mix(cWall, cTop, wDrape);
}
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
fn finishBasisU(a: vec3f, brushV: bool) -> vec3f {
  let u0 = crossAxis(a);
  return select(u0, cross(a, u0), brushV);
}
fn triplanarBrushedDir(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32, brushV: bool) -> f32 {
  if (!brushV) { return triplanarBrushed(p, nl, a, s, fp); }
  let u = finishBasisU(a, true);
  let v = -crossAxis(a);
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
fn triplanarCastGrain(p: vec3f, nl: vec3f, s: f32, fp: f32) -> f32 {
  let q = p / s;
  let w = triplanarWeights(nl);
  let g1 = vnoise(vec3f(q.yz * 1.4, 2.1)) * w.x + vnoise(vec3f(q.xz * 1.4, 6.3)) * w.y + vnoise(vec3f(q.xy * 1.4, 9.7)) * w.z;
  let g2 = vnoise(vec3f(q.yz * 3.0, 11.4)) * w.x + vnoise(vec3f(q.xz * 3.0, 15.2)) * w.y + vnoise(vec3f(q.xy * 3.0, 19.8)) * w.z;
  let g3 = vnoise(q * 6.0);
  return g1 * 0.48 * band(0.9, fp) + g2 * 0.32 * band(2.0, fp) + g3 * 0.20 * band(3.8, fp);
}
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
fn hash3v(p: vec3i) -> vec3f {
  let u = bitcast<vec3u>(p);
  let h0 = ((u.x * 1597334673u) ^ (u.y * 3812015801u) ^ (u.z * 2798796415u)) * 1597334673u;
  let h1 = ((u.x * 2798796415u) ^ (u.y * 1597334673u) ^ (u.z * 3812015801u)) * 3812015801u;
  let h2 = ((u.x * 3812015801u) ^ (u.y * 2798796415u) ^ (u.z * 1597334673u)) * 2798796415u;
  return vec3f(f32(h0 >> 8u), f32(h1 >> 8u), f32(h2 >> 8u)) / 16777216.0;
}
struct Leather3d { h: f32, crevice: f32, grad: vec3f }
fn leather3d(p: vec3f, s: f32, fp: f32) -> Leather3d {
  let q = p / s;
  let cell = vec3i(floor(q));
  let f = fract(q);
  var d1 = 8.0;
  var d2 = 8.0;
  var r1 = vec3f(0.0);
  var r2 = vec3f(0.0);
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let o = vec3i(dx, dy, dz);
        let pt = vec3f(o) + (0.14 + 0.72 * hash3v(cell + o));
        let r = pt - f;
        let d = dot(r, r);
        if (d < d1) {
          d2 = d1; r2 = r1;
          d1 = d; r1 = r;
        } else if (d < d2) {
          d2 = d; r2 = r;
        }
      }
    }
  }
  let diff = r2 - r1;
  let diffLen2 = dot(diff, diff);
  let edgeDir = select(vec3f(0.0, 0.0, 1.0), diff * inverseSqrt(max(diffLen2, 1e-8)), diffLen2 > 1e-8);
  let edgeDist = max(dot(0.5 * (r1 + r2), edgeDir), 0.0);
  let crevW = 0.28;
  let tC = clamp(edgeDist / crevW, 0.0, 1.0);
  let crevice = tC * tC * (3.0 - 2.0 * tC);
  let gradCrev = -edgeDir * ((6.0 * tC * (1.0 - tC)) / crevW);
  let domeArg = clamp(1.0 - d1 * 1.35, 0.0, 1.0);
  let dome = sqrt(domeArg);
  let gradDome = select(vec3f(0.0), (1.35 * r1) / max(dome, 0.18), domeArg > 1e-4);
  let hFine = clamp(dome * (0.36 + 0.64 * crevice), 0.0, 1.0);
  let gradFine = gradDome * (0.36 + 0.64 * crevice) + dome * 0.64 * gradCrev;
  let coarse = vnoise(q * 0.45 + vec3f(11.3, 4.7, 2.1));
  let bf = band(0.75, fp);
  let bfCoarse = band(0.40, fp);
  let hCoarse = mix(0.54, 0.36 + 0.38 * coarse, bfCoarse);
  let cCoarse = mix(0.58, 0.38 + 0.42 * coarse, bfCoarse);
  return Leather3d(mix(hCoarse, hFine, bf), mix(cCoarse, crevice, bf), gradFine * bf);
}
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
fn wireMeshHalfWidth(openArea: f32) -> f32 {
  return clamp((1.0 - sqrt(clamp(openArea, 0.10, 0.85))) * 0.5, 0.08, 0.25);
}
fn wireMeshPlaneCut(uv: vec2f, fp: f32, hw: f32) -> vec2f {
  let cell = vec2i(floor(uv));
  let f = fract(uv);
  let parity = ((cell.x + cell.y) & 1) == 0;
  let dH = abs(f.y - 0.5);
  let dV = abs(f.x - 0.5);
  let uH = clamp(dH / hw, 0.0, 1.0);
  let uV = clamp(dV / hw, 0.0, 1.0);
  let profH = sqrt(max(1.0 - uH * uH, 0.0));
  let profV = sqrt(max(1.0 - uV * uV, 0.0));
  let aa = clamp(fp * 0.18, 0.015, 0.075);
  let maskH = 1.0 - smoothstep(max(hw - aa, 0.005), hw + aa, dH);
  let maskV = 1.0 - smoothstep(max(hw - aa, 0.005), hw + aa, dV);
  let archH = 0.40 + 0.60 * (0.5 + 0.5 * cos(6.2831853 * (f.x - 0.5))) * select(0.55, 1.0, parity);
  let archV = 0.40 + 0.60 * (0.5 + 0.5 * cos(6.2831853 * (f.y - 0.5))) * select(1.0, 0.55, parity);
  let hH = profH * archH * maskH;
  let hV = profV * archV * maskV;
  return vec2f(clamp(max(hH, hV), 0.0, 1.0), clamp(max(maskH, maskV), 0.0, 1.0));
}
fn triplanarWireMeshOpen(p: vec3f, nl: vec3f, s: f32, fp: f32, openArea: f32) -> vec2f {
  let hw = wireMeshHalfWidth(openArea);
  let q = (p * 1.8) / s;
  let w = triplanarWeights(nl);
  let mfp = fp * 1.35;
  var acc = vec2f(0.0);
  var ws = 0.0;
  if (w.x > 1e-3) { acc += wireMeshPlaneCut(q.yz, mfp, hw) * w.x; ws += w.x; }
  if (w.y > 1e-3) { acc += wireMeshPlaneCut(q.xz, mfp, hw) * w.y; ws += w.y; }
  if (w.z > 1e-3) { acc += wireMeshPlaneCut(q.xy, mfp, hw) * w.z; ws += w.z; }
  return acc / max(ws, 1e-6);
}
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

fn woodGrainEval(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32) -> vec2f {
  let u = crossAxis(a);
  let v = cross(a, u);
  let q = vec3f(dot(p, u), dot(p, v), dot(p, a)) / s;
  let c = q * 0.135;
  let uBow = 1.15 * sin(c.z * 0.22 + 0.65) + 0.18 * c.z;
  let vBow = 0.45 * cos(c.z * 0.17 - 0.40);
  let ringBand = band(0.18, fp);
  let warp = fbm(vec3f(c.x * 0.26, c.y * 0.26, c.z * 0.055), 3, fp * 0.14);
  let radial = length(vec2f(c.x + uBow + 2.35, c.y + vBow - 1.15)) + warp * 1.95;
  let ph = fract(radial);
  let lateBand = pow(smoothstep(0.0, 0.28, ph) * (1.0 - smoothstep(0.68, 0.97, ph)), 1.35);
  let subRing = 0.5 + 0.5 * sin(radial * 12.56637 + warp * 1.8);
  let macroDrift = vnoise(vec3f(c.x * 0.14 + 4.1, c.y * 0.20 - 2.3, c.z * 0.035));
  let rawRing = clamp(lateBand * (0.86 + 0.14 * subRing) + (macroDrift - 0.5) * 0.44 * lateBand, 0.0, 1.0);
  let ringShaped = smoothstep(0.04, 0.92, rawRing);
  let ring = mix(0.5, ringShaped, ringBand);
  let streakBand = band(0.55, fp);
  let poreBand = band(0.95, fp);
  let fineWarp = vnoise(vec3f(q.x * 0.22, q.y * 0.22, q.z * 0.025)) * 1.2;
  let streak = vnoise(vec3f(q.x * 0.55 + fineWarp, q.y * 0.55 - fineWarp * 0.6, q.z * 0.045));
  let fiber = vnoise(vec3f(q.x * 1.05 + fineWarp, q.y * 1.05, q.z * 0.085));
  let pore = smoothstep(0.58, 0.86, fiber) * poreBand;
  let tone = clamp(ring + (streak - 0.5) * 0.26 * streakBand, 0.0, 1.0);
  let endBlend = smoothstep(0.75, 0.96, abs(dot(nl, a)));
  return vec2f(clamp(mix(tone, tone * 0.86 + fiber * 0.14, endBlend), 0.0, 1.0), pore);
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
    case 8u: { return triplanarCarbon(p, nl, a, s, fp).x; }
    case 9u: { return triplanarBrushed(p, nl, a, s, fp); }
    case 10u: { return triplanarCastGrain(p, nl, s, fp); }
    case 11u: { return leather3d(p, s, fp).h; }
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
fn woodGrainPlane(uv: vec2f, fp: f32) -> vec2f {
  let c = uv * 0.135;
  let warp = fbm(vec3f(c.x * 0.055, c.y * 0.26, 1.7), 3, fp * 0.14);
  let grainCoord = c.y + warp * 1.65;
  let ph = fract(grainCoord);
  let lateBand = pow(smoothstep(0.0, 0.28, ph) * (1.0 - smoothstep(0.68, 0.97, ph)), 1.35);
  let subRing = 0.5 + 0.5 * sin(grainCoord * 12.56637 + warp * 1.8);
  let macroDrift = vnoise(vec3f(c.x * 0.035 + 4.1, c.y * 0.18 - 2.3, 3.1));
  let ringBand = band(0.18, fp);
  let rawRing = clamp(lateBand * (0.86 + 0.14 * subRing) + (macroDrift - 0.5) * 0.44 * lateBand, 0.0, 1.0);
  let ring = mix(0.5, smoothstep(0.04, 0.92, rawRing), ringBand);
  let streakBand = band(0.55, fp);
  let poreBand = band(0.95, fp);
  let fineWarp = vnoise(vec3f(uv.x * 0.025, uv.y * 0.22, 5.3)) * 1.2;
  let streak = vnoise(vec3f(uv.x * 0.045, uv.y * 0.55 + fineWarp, 2.7));
  let fiber = vnoise(vec3f(uv.x * 0.085, uv.y * 1.05 + fineWarp, 7.9));
  let pore = smoothstep(0.58, 0.86, fiber) * poreBand;
  let tone = clamp(ring + (streak - 0.5) * 0.26 * streakBand, 0.0, 1.0);
  return vec2f(tone, pore);
}
fn woodGrainTriplanar(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32) -> vec2f {
  let u = crossAxis(a);
  let v = cross(a, u);
  let q = vec3f(dot(p, u), dot(p, v), dot(p, a)) / s;
  let w = triplanarWeights(vec3f(dot(nl, u), dot(nl, v), dot(nl, a)));
  var acc = vec2f(0.0);
  var ws = 0.0;
  if (w.x > 1e-3) { acc += woodGrainPlane(vec2f(q.z, q.y), fp) * w.x; ws += w.x; }
  if (w.y > 1e-3) { acc += woodGrainPlane(vec2f(q.z, q.x), fp) * w.y; ws += w.y; }
  if (w.z > 1e-3) { acc += woodGrainPlane(vec2f(q.x, q.y), fp) * w.z; ws += w.z; }
  return acc / max(ws, 1e-6);
}
fn woodGrainAxis(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32) -> vec2f {
  let u = crossAxis(a);
  let v = cross(a, u);
  let q = vec3f(dot(p, u), dot(p, v), dot(p, a)) / s;
  let nF = vec3f(dot(nl, u), dot(nl, v), dot(nl, a));
  let w = triplanarWeights(nF);
  let across = select(q.x, q.y, w.x > w.y);
  return woodGrainPlane(vec2f(q.z, across), fp);
}
fn woodGrainEvalMapped(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32, mappingMode: u32) -> vec2f {
  if (mappingMode == 1u) { return woodGrainTriplanar(p, nl, a, s, fp); }
  if (mappingMode == 2u) { return woodGrainAxis(p, nl, a, s, fp); }
  return woodGrainEval(p, nl, a, s, fp);
}
fn reliefMapped(kind: u32, p: vec3f, nl: vec3f, a: vec3f, o: vec3f, s: f32, fp: f32, brushV: bool, mappingMode: u32) -> f32 {
  if (kind == 5u && brushV) {
    let q = p / s;
    let rel = p - o;
    let along = dot(rel, a) / s;
    let b = finishBasisU(a, true);
    let b1 = band(1.0, fp);
    return (vnoise(vec3f(dot(rel, b) / s * 0.03, along, dot(rel, cross(a, b)) / s)) * 0.7 * b1 + 0.3 * vnoise(q * vec3f(2.0, 0.2, 2.0)) * band(2.0, fp));
  }
  if (kind == 9u && brushV) { return triplanarBrushedDir(p, nl, a, s, fp, true); }
  if (kind == 15u && mappingMode != 0u) {
    let wd = woodGrainEvalMapped(p - o, nl, a, s, fp, mappingMode);
    return wd.x * 0.55 - wd.y * 0.65;
  }
  return relief(kind, p, nl, a, o, s, fp);
}
fn finishLook(kind: u32) -> vec3f {
  switch kind {
    case 1u: { return vec3f(0.35, 0.10, 0.0); }
    case 2u: { return vec3f(0.9, 0.22, 0.0); }
    case 3u: { return vec3f(0.3, 0.02, 0.45); }
    case 4u: { return vec3f(0.18, 0.02, 0.82); }
    case 5u: { return vec3f(0.08, 0.04, 0.75); }
    case 6u: { return vec3f(1.15, 0.08, 0.0); }
    case 7u: { return vec3f(0.3, 0.25, 0.0); }
    case 8u: { return vec3f(0.36, 0.04, 0.65); }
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
  let finishCode = u32(object.finish.x + 0.5);
  let kind = finishCode & 31u;
  let brushV = (finishCode & 32u) != 0u;
  let mappingMode = (finishCode >> 6u) & 3u;
  if (kind == 0u) { return layer; }
  let s = max(object.finish.y, 1e-6);
  let aLen2 = dot(object.finishAxis.xyz, object.finishAxis.xyz);
  let a = select(vec3f(0.0, 0.0, 1.0), object.finishAxis.xyz * inverseSqrt(max(aLen2, 1e-12)), aLen2 > 1e-12);
  let o = object.finishOrigin.xyz;
  let look = finishLook(kind);
  let k = object.finish.z;
  
  let fpScale = select(select(1.0, 0.42, kind >= 8u || kind == 6u), 0.65, kind == 11u);
  let fp = (footprint * fpScale) / s;
  
  let fade = select(select(select(band(1.0, fp), band(0.45, fp), kind == 11u), band(0.18, fp), kind == 15u), 1.0 - smoothstep(0.18, 0.44, fp), kind == 4u);
  let r = meshAxes();
  let nl = normalize(transpose(r) * n);
  if (kind == 11u) {
    let leath = leather3d(local, s, fp);
    let gtRaw = leath.grad - dot(leath.grad, nl) * nl;
    let gtLen = length(gtRaw);
    let gt = gtRaw * (1.45 / max(gtLen + 0.55, 1.45));
    let nFade = 1.0 - smoothstep(0.16, 0.58, fp);
    let nLoc = nl - look.x * k * nFade * gt;
    let nLocLen2 = dot(nLoc, nLoc);
    let nPert = select(nl, nLoc * inverseSqrt(max(nLocLen2, 1e-8)), nLocLen2 > 1e-8);
    let nWRaw = r * nPert;
    let nWLen2 = dot(nWRaw, nWRaw);
    layer.n = select(n, nWRaw * inverseSqrt(max(nWLen2, 1e-8)), nWLen2 > 1e-8);
    if (dot(layer.n, n) < 0.08) { layer.n = n; }
    let coatBlend = 0.32 * nFade;
    let cnRaw = mix(n, layer.n, coatBlend);
    let cnLen2 = dot(cnRaw, cnRaw);
    layer.coatN = select(n, cnRaw * inverseSqrt(max(cnLen2, 1e-8)), cnLen2 > 1e-8);
    let tone = clamp(leath.h * 0.55 + leath.crevice * 0.45, 0.0, 1.0);
    let cav = clamp(leath.crevice * (0.35 + 0.65 * leath.h), 0.0, 1.0);
    let cavEff = clamp(k * 1.65, 0.0, 1.0);
    layer.albedoScale = mix(1.0, mix(0.74, 1.10, tone), k);
    layer.specOcc = mix(1.0, mix(0.08, 0.56, cav), cavEff);
    layer.coat *= mix(1.0, mix(0.05, 0.48, cav), cavEff);
    let slope2 = dot(gt, gt) * (look.x * k) * (look.x * k);
    let toksvigVar = (0.16 * smoothstep(0.08, 0.56, fp) + 0.14 * min(slope2, 1.2) * smoothstep(0.04, 0.42, fp)) * k;
    let rBase = clamp(rough0 + mix(0.24, -0.09, clamp(leath.h * 0.65 + leath.crevice * 0.35, 0.0, 1.0)) * k + (1.0 - fade) * 0.08 * k, 0.04, 1.0);
    layer.rough = clamp(sqrt(rBase * rBase + toksvigVar), 0.04, 1.0);
    layer.coatRough = clamp(sqrt(layer.coatRough * layer.coatRough + toksvigVar * 0.75), 0.04, 1.0);
    return layer;
  }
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
  let h0 = reliefMapped(kind, local, nl, a, o, s, fp, brushV, mappingMode);
  var gtEff = vec3f(0.0);
  if (fade > 0.0) {
    let e = select(select(select(select(0.12 * s, 0.18 * s, kind == 8u || kind == 6u || kind == 11u), 0.10 * s, kind == 9u), 0.22 * s, kind == 15u), 0.055 * s, kind == 12u);
    let g = vec3f(reliefMapped(kind, local + vec3f(e, 0.0, 0.0), nl, a, o, s, fp, brushV, mappingMode) - h0, reliefMapped(kind, local + vec3f(0.0, e, 0.0), nl, a, o, s, fp, brushV, mappingMode) - h0, reliefMapped(kind, local + vec3f(0.0, 0.0, e), nl, a, o, s, fp, brushV, mappingMode) - h0) / (e / s);
    let gt = g - dot(g, nl) * nl;
    let gtLen = length(gt);
    gtEff = select(gt, gt * min(1.0, 1.5 / max(gtLen, 1e-6)), kind == 8u);
    layer.n = normalize(r * normalize(nl - look.x * k * fade * gtEff));
    if (dot(layer.n, n) < 0.05) { layer.n = n; }
  }
  layer.rough = clamp(rough0 + look.y * k + (1.0 - fade) * look.x * k * 0.25, 0.04, 1.0);
  if (kind == 8u) {
    let carb = triplanarCarbon(local, nl, a, s, fp);
    let specAA = smoothstep(0.08, 0.65, fp) * k;
    layer.albedoScale = mix(1.0, carb.y, fade * k);
    let baseRough = rough0 + mix(0.08, -0.02, carb.x) * k * fade + (1.0 - fade) * 0.06 * k;
    let gradEnergy = min(dot(gtEff, gtEff) * look.x * look.x * k * k * fade * fade, 1.0);
    layer.rough = clamp(sqrt(baseRough * baseRough + 0.035 * specAA + 0.025 * gradEnergy * smoothstep(0.05, 0.45, fp)), 0.06, 1.0);
    layer.coatRough = clamp(sqrt(layer.coatRough * layer.coatRough + 0.0025 * specAA), 0.04, 1.0);
    let u = carbonDrapeU(a);
    let v = cross(a, u);
    let nF = vec3f(dot(nl, u), dot(nl, v), dot(nl, a));
    let nzUp = max(nF.z, -0.85);
    let kUp = 1.0 / (1.0 + nzUp);
    let tU_up = vec3f(1.0 - nF.x * nF.x * kUp, -nF.x * nF.y * kUp, -nF.x);
    let tV_up = vec3f(-nF.x * nF.y * kUp, 1.0 - nF.y * nF.y * kUp, -nF.y);
    let nzDn = max(-nF.z, -0.85);
    let kDn = 1.0 / (1.0 + nzDn);
    let tU_dn = vec3f(1.0 - nF.x * nF.x * kDn, -nF.x * nF.y * kDn, nF.x);
    let tV_dn = vec3f(-nF.x * nF.y * kDn, 1.0 - nF.y * nF.y * kDn, nF.y);
    let useDn = nF.z < -0.82;
    let tU_f = select(tU_up, tU_dn, useDn);
    let tV_f = select(tV_up, tV_dn, useDn);
    let uAxis = u * tU_f.x + v * tU_f.y + a * tU_f.z;
    let vAxis = u * tV_f.x + v * tV_f.y + a * tV_f.z;
    let dirl = select(vAxis, uAxis, carb.z >= 0.5);
    let dw = r * dirl;
    let d = dw - dot(dw, layer.n) * layer.n;
    let anisoMix = abs(carb.z * 2.0 - 1.0);
    let poleDamp = 1.0 - smoothstep(0.0, 0.08, 0.08 - abs(nF.z + 0.82));
    let anisoAA = 1.0 - 0.45 * specAA;
    if (dot(d, d) > 1e-12) { layer.along = normalize(d); layer.aniso = look.z * anisoMix * poleDamp * anisoAA * fade * k; }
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
    let wd = woodGrainEvalMapped(local - o, nl, a, s, fp, mappingMode);
    let ringAlb = mix(0.54, 1.18, wd.x);
    let veinDepth = mix(0.72, 1.14, wd.x);
    let woodAlb = ringAlb * veinDepth * (1.0 - wd.y * 0.34);
    layer.albedoScale = mix(1.0, woodAlb, fade * k);
    layer.specOcc = mix(1.0, 1.0 - wd.y * 0.48, fade * k);
    layer.rough = clamp(rough0 + (mix(0.14, -0.05, wd.x) + wd.y * 0.16) * k + (1.0 - fade) * 0.06 * k, 0.04, 1.0);
  } else if (kind == 6u) {
    layer.albedoScale = mix(1.0, mix(0.78, 1.10, h0), fade * k);
    layer.rough = clamp(rough0 + (0.04 + (1.0 - h0) * 0.14) * k + (1.0 - fade) * 0.06 * k, 0.04, 1.0);
  }
  if (look.z > 0.0) {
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
    if (kind == 5u && brushV) { dirl = finishBasisU(a, true); }
    if (kind == 9u) {
      let u0 = crossAxis(a);
      let v0 = cross(a, u0);
      let u = select(u0, v0, brushV);
      let v = select(v0, -u0, brushV);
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
fn anisoAlphas(a: f32, k: f32) -> vec2f {
  let r = sqrt(max(a, 1e-6));
  let kc = clamp(k, 0.0, 0.95);
  let rb = r + (max(r, 0.72) - r) * (kc * kc);
  return vec2f(max(a, 0.002), max(rb * rb, 0.002));
}
fn ggxAniso(n: vec3f, h: vec3f, t: vec3f, a: f32, k: f32) -> f32 {
  let b = cross(n, t);
  let ab2 = anisoAlphas(a, k);
  let at = ab2.x;
  let ab = ab2.y;
  let x = dot(t, h) / at;
  let y = dot(b, h) / ab;
  let z = dot(n, h);
  let d = x * x + y * y + z * z;
  return 1.0 / (PI * at * ab * d * d);
}
fn smithAniso(nov: f32, nol: f32, tv: f32, bv: f32, tl: f32, bl: f32, at: f32, ab: f32) -> f32 {
  let gv = nol * sqrt(at * at * tv * tv + ab * ab * bv * bv + nov * nov);
  let gl = nov * sqrt(at * at * tl * tl + ab * ab * bl * bl + nol * nol);
  return 0.5 / max(gv + gl, 1e-5);
}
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
fn filmTint(nov: f32, film: f32, world: vec3f) -> vec3f {
  let thick = 1.2 + 0.8 * vnoise(meshPoint(world) * 0.05);
  let t = 0.5 + 0.5 * cos(6.2831853 * (thick * (1.0 - 0.6 * nov) + vec3f(0.0, 0.33, 0.67)));
  return mix(vec3f(1.0), 0.45 + 0.55 * t, clamp(film, 0.0, 1.0) * (0.35 + 0.65 * pow(1.0 - nov, 2.0)));
}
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
  let f0 = mix(vec3f(0.04) * layer.specOcc, base, metallic) * tint;
  let f = schlick(f0, max(dot(v, h), 0.0));
  var dist = ggx(max(dot(n, h), 0.0), a);
  var vis = smith(nov, nol, a);
  var aEff = a;
  if (layer.aniso > 0.0) {
    let ab2 = anisoAlphas(a, layer.aniso);
    let b = cross(n, layer.along);
    let tv = dot(layer.along, v);
    let bv = dot(b, v);
    dist = ggxAniso(n, h, layer.along, a, layer.aniso);
    vis = smithAniso(nov, nol, tv, bv, dot(layer.along, l), dot(b, l), ab2.x, ab2.y);
    let aV2 = ab2.x * ab2.x * tv * tv + ab2.y * ab2.y * bv * bv;
    aEff = clamp(sqrt(ab2.x * ab2.y * 0.5 + aV2 * 0.5), 0.002, 1.0);
  }
  let eGgx = ggxDirAlbedo(nov, aEff);
  let fMs = vec3f(1.0) + clamp(f0, vec3f(0.0), vec3f(1.0)) * (1.0 / eGgx - 1.0);
  let baseSpecScale = 1.0 - layer.coat * (1.0 - metallic) * 0.75;
  let spec = dist * vis * f * fMs * baseSpecScale;
  let specEnergy = clamp(f * fMs * baseSpecScale, vec3f(0.0), vec3f(1.0));
  let diffuse = (vec3f(1.0) - specEnergy) * (1.0 - metallic) * base / PI;
  var c = (diffuse + spec) * nol;
  if (layer.coat > 0.0) {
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
