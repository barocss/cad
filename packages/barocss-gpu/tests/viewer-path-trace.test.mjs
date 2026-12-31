import test from 'node:test';
import assert from 'node:assert/strict';
import { PathTraceSession } from '../dist/viewer/path-trace.js';
import { Camera } from '../dist/viewer/camera.js';
import { traceScene, traceSize } from '../dist/viewer/path-trace-scene.js';
import {
  balanceHeuristicMis,
  buildEnvImportanceCdf,
  buildEnvImportanceCdfHdr,
  evalEnvImportancePdf,
  packEnvCdfBuffer,
  sampleEnvImportanceCdf,
} from '../dist/viewer/path-trace-env.js';
import { pathTraceAtrousWGSL, pathTraceBlitWGSL, pathTraceBloomBlurWGSL, pathTraceBloomExtractWGSL, pathTraceDisplayWGSL, pathTraceWGSL } from '../dist/viewer/shaders/path-trace.js';
import { surfaceWGSL } from '../dist/viewer/shaders/surface.js';
import { pickWGSL } from '../dist/viewer/shaders/pick.js';
import { materialLayerWGSL } from '../dist/viewer/shaders/material-layer.js';
import { outputColorWGSL } from '../dist/viewer/shaders/output-color.js';
import { outputWGSL } from '../dist/viewer/shaders/output.js';
import { STUDIO_ENVIRONMENTS, studioEnvironment, studioEnvironmentHdr, encodeRgba16Float, floatToHalf } from '../dist/viewer/studio-env.js';
import { linear, packFrame, packOutput } from '../dist/viewer/lights.js';
import { FRAME_BYTES, MAX_CLIP_PLANES, MAX_DIRECTIONAL, MAX_OUTLINES, MAX_POINT, MAX_SHADOWS, MAX_SPOT, OBJECT_BYTES } from '../dist/viewer/shaders.js';
import { renderStyleOf } from '../dist/viewer/viewer-types.js';
import { Geometry, Mesh, localBboxCenter, materialOf, packSurfaceFinishCode, resolveFinishAxis, hasExplicitFinishAxis } from '../dist/viewer/scene.js';
import { computeOcclusionFrame } from '../dist/viewer/viewer-helpers.js';
import { Scene } from '../dist/api/scene.js';
import { productStudioWGSL } from '../dist/viewer/shaders/product-studio.js';
import { prepareGeometry } from '../dist/viewer/geometry.js';
import { translation } from '../dist/viewer/math.js';
import { packedRayHit } from '../dist/compute/bvhPack.js';
const owner = { requestRender() {}, sceneMoved() {} };
const mesh = options => new Mesh(new Geometry(prepareGeometry({ positions: [0, 0, 0, 2, 0, 0, 0, 2, 0], uvs: [0, 0, 1, 0, 0, 1] }), owner), owner, 1, options ?? {});
test('path trace packed source ids, material and instance attributes survive world transforms', () => {
  const m = mesh({ material: { color: '#ff0000', metallic: 0.75, roughness: 0.2, finish: { kind: 'brushed', scale: 2 }, clearcoat: 0.4, film: 0.5 }, transform: translation([3, 4, 0]), instances: { transforms: [...translation([0, 0, 5]), ...translation([10, 0, 0])], colors: [1, 0.5, 1, 0.25, 1, 1] } });
  const p = traceScene([m]);
  assert.equal(p.bvh.triangleCount, 2); assert.equal(p.attributes.length, 64); assert.equal(p.materials.length, 52);
  assert.deepEqual([...p.materials.slice(16, 21)], [1, 0, 0, 1, 0.75]);
  assert.equal(p.materials[24], 5); assert.equal(p.materials[25], 2); assert.equal(p.materials[35], 0.5);
  assert.equal(p.attributes[0], 0); assert.equal(p.attributes[2], 1); assert.equal(p.attributes[3], 0);
  assert.deepEqual([...p.attributes.slice(24, 30)], [0, 0, 1, 0, 0, 1]);
  assert.equal(packedRayHit(p.bvh, 3.5, 4.5, 10, 0, 0, -1), 5);
  assert.equal(packedRayHit(p.bvh, 13.5, 4.5, 10, 0, 0, -1), 10);
  const old = [...p.materials]; m.material = { roughness: 0.9 }; m.transform = translation([90, 0, 0]);
  assert.deepEqual([...p.materials], old); assert.equal(packedRayHit(p.bvh, 3.5, 4.5, 10, 0, 0, -1), 5);
});
test('path trace excludes invisible/unbounded overlays and refuses unsupported surfaces', () => {
  const a = mesh({ visible: false }), b = mesh({ bounded: false }), c = mesh();
  const catcher = mesh({ material: { shadowOnly: true } });
  assert.equal(traceScene([a, b, catcher, c]).bvh.triangleCount, 1);
  assert.throws(() => traceScene([a, b]), { code: 'PATH_TRACE_UNSUPPORTED' });
  c.material = { shader: { expression: 'vec3f(1.0)' } };
  assert.throws(() => traceScene([c]), { code: 'PATH_TRACE_UNSUPPORTED' });
});
test('path trace uses inverse transpose normals under an instance scale', () => {
  const m = mesh({ instances: { transforms: [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 0, 0, 0, 1] } });
  const p = traceScene([m]); assert.deepEqual([...p.attributes.slice(0, 3)], [0, 0, 1]);
});
test('path trace refuses invalid output sizes before allocation', () => {
  for (const pair of [[0, 1], [1.5, 2], [1, NaN], [4097, 1]]) assert.throws(() => traceSize(...pair, 4096), { code: 'SIZE_INVALID' });
  assert.doesNotThrow(() => traceSize(321, 241, 4096));
});
test('path trace packs dielectric transmission and ior into TraceMaterial alongside emissive vec4f', () => {
  const glass = mesh({ material: { color: '#d8f0ff', roughness: 0.08, transmission: 0.92, ior: 1.58 } });
  const fallback = mesh({ material: { color: '#ffffff' } });
  const p = traceScene([glass, fallback]);
  assert.equal(p.materials.length, 104);
  assert.ok(Math.abs(p.materials[46] - 0.92) < 1e-6);
  assert.ok(Math.abs(p.materials[47] - 1.58) < 1e-6);
  assert.equal(p.materials[52 + 46], 0);
  assert.equal(p.materials[52 + 47], 1.5);
});

test('#1547 Phase 2: HDRI 2D CDF importance sampling concentrates rays on bright hotspot & satisfies MIS conservation', () => {
  // 16x8 equirectangular map with a bright sun patch at (x=12, y=3)
  const w = 16, h = 8;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 8; rgba[i * 4 + 1] = 10; rgba[i * 4 + 2] = 14; rgba[i * 4 + 3] = 255;
  }
  const sunIdx = (3 * w + 12) * 4;
  rgba[sunIdx] = 255; rgba[sunIdx + 1] = 250; rgba[sunIdx + 2] = 230;

  const cdf = buildEnvImportanceCdf(rgba, w, h);
  assert.ok(cdf.totalWeight > 0);
  assert.equal(cdf.marginalCdf[h - 1], 1);
  const packed = packEnvCdfBuffer(cdf);
  assert.equal(packed.length, 4 + h + w * h);
  assert.equal(packed[0], w);
  assert.equal(packed[1], h);

  // Sample 1000 stratified points: bright sun texel should capture a large fraction of samples
  let sunHits = 0;
  for (let i = 0; i < 40; i++) {
    for (let j = 0; j < 25; j++) {
      const s = sampleEnvImportanceCdf(cdf, (i + 0.5) / 40, (j + 0.5) / 25);
      assert.ok(s.pdf > 0);
      const sx = Math.floor(s.uv[0] * w), sy = Math.floor(s.uv[1] * h);
      if (sx === 12 && sy === 3) sunHits++;
      const evalPdf = evalEnvImportancePdf(cdf, s.dir);
      assert.ok(evalPdf > 0);
    }
  }
  assert.ok(sunHits > 200, `expected >200/1000 samples on bright sun hotspot, got ${sunHits}`);

  // Balance heuristic MIS conservation: w(a,b) + w(b,a) === 1
  const wA = balanceHeuristicMis(2.4, 0.6);
  const wB = balanceHeuristicMis(0.6, 2.4);
  assert.ok(Math.abs(wA + wB - 1) < 1e-12);
});

test('#1547 Phase 2: pathTraceWGSL & pathTraceBlitWGSL include section cap hatching, Beer-Lambert absorption, HDRI MIS & direct blit', () => {
  assert.ok(pathTraceWGSL.includes('fn sectionCap('));
  assert.ok(pathTraceWGSL.includes('fn isoHatchColor('));
  assert.ok(pathTraceWGSL.includes('fn sampleEnvImportance('));
  assert.ok(pathTraceWGSL.includes('fn misBalance('));
  assert.ok(pathTraceWGSL.includes('exp(-sigmaA * (h.t / attenDist))'));
  assert.ok(pathTraceBlitWGSL.includes('textureSample(srcTex, srcSampler, in.uv)'));
});

test('path-tracer preserves micro-surface finishes via finished guide normals and albedo edge-stopping, plus studio-warm preset', () => {
  // Trace keeps <= 8 storage buffer bindings (binding 11 is a storage texture, not a storage buffer).
  const storageMatches = pathTraceWGSL.match(/var<storage,/g) ?? [];
  assert.ok(storageMatches.length <= 8, `expected <= 8 storage buffers in trace shader, got ${storageMatches.length}`);
  assert.ok(pathTraceWGSL.includes('guideAlbedoOut: texture_storage_2d<rgba8unorm, write>'));
  assert.ok(pathTraceWGSL.includes('guide = vec4f(gLayer.n, h.t);'));
  assert.ok(pathTraceWGSL.includes('textureStore(guideAlbedoOut,'));
  assert.ok(pathTraceAtrousWGSL.includes('guideAlbedo: texture_2d<f32>'));
  assert.ok(pathTraceAtrousWGSL.includes('let albedoSigma = select(0.08, 0.025, isFinish);'));
  assert.ok(pathTraceAtrousWGSL.includes('let normalPow = select(14.0, 64.0, isFinish);'));

  // Calibrated brushed_metal, straight_knurl, bead_blasted, and wire_mesh parameters stay wired identically across raster & path-trace.
  assert.ok(materialLayerWGSL.includes('q.z * 3.6'));
  assert.ok(materialLayerWGSL.includes('case 9u: { return vec3f(0.24, 0.04, 0.62); }'));
  assert.ok(materialLayerWGSL.includes('case 12u: { return vec3f(0.022, 0.035, 0.0); }'));
  assert.ok(materialLayerWGSL.includes('case 13u: { return vec3f(0.78, 0.03, 0.48); }'));
  assert.ok(materialLayerWGSL.includes('case 14u: { return vec3f(1.10, 0.06, 0.0); }'));
  assert.ok(materialLayerWGSL.includes('let ribCount = floor(clamp(rawRibs, 16.0, 240.0) + 0.5);'));
  assert.ok(materialLayerWGSL.includes('let q = (p * 1.8) / s;'));
  assert.ok(materialLayerWGSL.includes('mix(1.08, 1.72, wm.x)'));
  assert.ok(materialLayerWGSL.includes('let cavityAlbedo = 0.03;'));
  assert.ok(materialLayerWGSL.includes('let cavityRough = 0.76;'));
  assert.ok(materialLayerWGSL.includes('mix(0.84, 1.14, kn.x)'));
  assert.ok(pathTraceWGSL.includes('let hitProb = select(base.a, 1.0, transmissive);'));
  assert.ok(pathTraceWGSL.includes('fn traceShadowCatcher('));

  // Warm-neutral softbox preset is backward-compatible with cad & product.
  assert.equal(renderStyleOf('studio-warm'), 'studio-warm');
  assert.ok(STUDIO_ENVIRONMENTS.includes('studio-warm'));
  const env = studioEnvironment('studio-warm', 256);
  assert.equal(env.data.length, 256 * 128 * 4);
  const at = (az, el) => {
    const x = Math.floor(((az + 180) / 360) * env.width);
    const y = Math.floor(((90 - el) / 180) * env.height);
    const o = (y * env.width + x) * 4;
    return [env.data[o], env.data[o + 1], env.data[o + 2]];
  };
  const key = at(-120, 52), mid = at(40, 10);
  assert.ok(key[0] >= key[2], 'studio-warm key panel is warm-neutral (R >= B)');
  assert.ok(key[0] > mid[0] + 150, `studio-warm preserves deep negative-fill contrast (key=${key[0]}, mid=${mid[0]})`);
  assert.ok(mid[0] <= 65, `studio-warm negative-fill mid band stays dark (got sRGB ${mid[0]})`);

  const vp = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const cam = { position: [0, 0, 5], target: [0, 0, 0], up: [0, 0, 1], basis: () => ({ right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] }), near: 0.1, far: 100 };
  const shadowActiveZ = 40 + (MAX_DIRECTIONAL + MAX_POINT) * 8 + MAX_SPOT * 16 + 52 + MAX_CLIP_PLANES * 4 + MAX_SHADOWS * 20 + 2;
  const fCad = new Uint32Array(packFrame(vp, cam, [], { renderStyle: 'cad' }).buffer);
  const fProd = new Uint32Array(packFrame(vp, cam, [], { renderStyle: 'product' }).buffer);
  const fWarm = new Uint32Array(packFrame(vp, cam, [], { renderStyle: 'studio-warm' }).buffer);
  assert.equal(fCad[shadowActiveZ] >>> 16, 0);
  assert.equal(fProd[shadowActiveZ] >>> 16, 1);
  assert.equal(fWarm[shadowActiveZ] >>> 16, 3);
  const outWarm = new Float32Array(packOutput({ renderStyle: 'studio-warm' }));
  assert.equal(outWarm[4 + MAX_OUTLINES * 4 + 54], 1, 'packOutput activates studio floor treatment for studio-warm');
});

test('PathTraceSession rejects non-finite shadowCatcher center/color/keyDir and negative color before allocation', async () => {
  const fakeDevice = { limits: { maxTextureDimension2D: 4096 } };
  const snap = {
    meshes: [mesh()],
    camera: new Camera({ position: [0, 0, 5], target: [0, 0, 0] }),
    environment: {},
    lights: [],
    background: null,
    width: 2,
    height: 2,
    clipped: false,
  };
  for (const shadowCatcher of [
    { height: 0, center: [NaN, 0, 0] },
    { height: 0, center: [0, Infinity, 0] },
    { height: 0, color: [NaN, 0, 0] },
    { height: 0, color: [-0.1, 0, 0] },
    { height: 0, keyDir: [NaN, 0, 1] },
    { height: 0, keyDir: [0, -Infinity, 1] },
  ]) {
    await assert.rejects(
      PathTraceSession.create(fakeDevice, snap, { shadowCatcher }, () => {}),
      { code: 'MATERIAL_INVALID' },
    );
  }
});

test('true HDR studioEnvironmentHdr, HDR CDF, rgba16float packing, and mm Beer-Lambert attenuationDistance', async () => {
  const hdr = studioEnvironmentHdr('studio-warm', 256);
  assert.equal(hdr.width, 256);
  assert.equal(hdr.height, 128);
  assert.equal(hdr.data.length, 256 * 128 * 4);
  const at = (az, el) => {
    const x = Math.floor(((az + 180) / 360) * hdr.width);
    const y = Math.floor(((90 - el) / 180) * hdr.height);
    const o = (y * hdr.width + x) * 4;
    return [hdr.data[o], hdr.data[o + 1], hdr.data[o + 2]];
  };
  const key = at(-120, 50), strip = at(20, 60), fill = at(62, 24), mid = at(-80, 5);
  assert.ok(key[0] >= 5.5 && key[0] <= 7.5 && strip[0] >= 5.5 && strip[0] <= 7.5, `expected satin HDR softbox strips 5.5..7.5 linear (key=${key[0]}, strip=${strip[0]})`);
  assert.ok(fill[0] >= 2.0 && fill[0] > fill[2], `expected warm +Y/+X fill card >= 2.0 with R > B (fill=${fill})`);
  assert.ok(mid[0] > 0.015 && mid[0] <= 0.06, `expected dark negative fill 0.015..0.06 linear (mid=${mid[0]})`);
  assert.ok(strip[0] / mid[0] >= 120, `expected >= 120:1 HDR dynamic range (ratio=${strip[0] / mid[0]})`);
  const darkTrough = at(142, -5), bounceAccent = at(162, -36), barrelFill = at(112, -16);
  assert.ok(barrelFill[0] >= 1.9 && barrelFill[0] <= 2.3, `expected warm satin barrel fill near 2.05 (got ${barrelFill[0]})`);
  assert.ok(bounceAccent[0] >= 7.0 && darkTrough[0] <= 2.0 && bounceAccent[0] > darkTrough[0] * 4, `expected directional +Y bounce contrast for turned butterfly (trough=${darkTrough[0]}, accent=${bounceAccent[0]})`);
  // Symmetric -Y directional bounce contrast for -Y diamond-turned knobs (mirror ray az~-54, el~-20).
  const negFill = at(-20, -16), negTrough = at(-50, -12), negAccent = at(-74, -36);
  assert.ok(negFill[0] >= 1.0 && negFill[0] <= 1.3, `expected -Y warm fill near 1.1 (got ${negFill[0]})`);
  assert.ok(negAccent[0] >= 6.0 && negTrough[0] <= 1.5 && negAccent[0] > negTrough[0] * 4, `expected directional -Y bounce contrast for turned butterfly (trough=${negTrough[0]}, accent=${negAccent[0]})`);

  const half = encodeRgba16Float(new Float32Array([0, 0.02, 13.5, 1]));
  assert.equal(half.length, 4);
  assert.equal(half[0], 0);
  assert.ok(half[2] > 0 && half[2] < 0x7c00, '13.5 encodes as finite fp16');
  // IEEE-754 fp16 edge cases: rounding carry (`+` not `|`), finite saturation at 65504 (`0x7bff`), NaN & Infinity.
  assert.equal(floatToHalf(1.9999), 0x4000, '1.9999 rounds up to 2.0');
  assert.equal(floatToHalf(7.999), 0x4800, '7.999 rounds up to 8.0');
  assert.equal(floatToHalf(65520), 0x7bff, '65520 clamps to max finite fp16 65504');
  assert.equal(floatToHalf(1e6), 0x7bff, '1e6 clamps to max finite fp16 65504');
  assert.equal(floatToHalf(-1e6), 0xfbff, '-1e6 clamps to -65504');
  assert.equal(floatToHalf(Infinity), 0x7c00, '+Infinity stays +Infinity');
  assert.equal(floatToHalf(-Infinity), 0xfc00, '-Infinity stays -Infinity');
  assert.ok((floatToHalf(NaN) & 0x7c00) === 0x7c00 && (floatToHalf(NaN) & 0x03ff) !== 0, 'NaN stays NaN');

  const cdfOverflow = buildEnvImportanceCdfHdr(new Float32Array([1e6, 0, 0, 1, 65504, 0, 0, 1]), 2, 1);
  assert.equal(cdfOverflow.conditionalCdf[0], 0.5, 'HDR CDF clamps weights to fp16 max 65504');

  const cdf = buildEnvImportanceCdfHdr(hdr.data, hdr.width, hdr.height);
  assert.equal(cdf.marginalCdf[hdr.height - 1], 1);
  assert.ok(cdf.totalWeight > 0);

  assert.ok(pathTraceWGSL.includes('var envHdr: texture_2d<f32>'));
  assert.ok(pathTraceWGSL.includes('throughput *= exp(-sigmaA * (h.t / attenDist));'));
  const fakeDevice = { limits: { maxTextureDimension2D: 4096 } };
  const snap = { meshes: [mesh()], camera: new Camera({ position: [0, 0, 5], target: [0, 0, 0] }), environment: {}, lights: [], background: null, width: 2, height: 2, clipped: false };
  await assert.rejects(PathTraceSession.create(fakeDevice, snap, { attenuationDistance: 0 }, () => {}), { code: 'MATERIAL_INVALID' });
  await assert.rejects(PathTraceSession.create(fakeDevice, snap, { attenuationDistance: -5 }, () => {}), { code: 'MATERIAL_INVALID' });
  await assert.rejects(PathTraceSession.create(fakeDevice, snap, { hdrEnvironment: { width: 2, height: 2, data: new Float32Array(4) } }, () => {}), { code: 'MATERIAL_INVALID' });
});

test('brushed_metal aligns grooves and tangent frame to finishAxis, and turned radial caps stay NaN-safe with albedo modulation', () => {
  // brushed_metal (kind 9u) rotates triplanar space & pole blend around object.finishAxis instead of hardcoding +Z.
  assert.ok(materialLayerWGSL.includes('fn triplanarBrushed(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32) -> f32'));
  assert.ok(materialLayerWGSL.includes('case 9u: { return triplanarBrushed(p, nl, a, s, fp); }'));
  assert.ok(materialLayerWGSL.includes('let q = vec3f(dot(p, u), dot(p, v), dot(p, a)) / s;'));
  assert.ok(materialLayerWGSL.includes('let poleBlend = smoothstep(0.55, 0.88, abs(dot(nl, a)));'));
  assert.ok(materialLayerWGSL.includes('let dH = cross(nl, a);'));
  assert.ok(materialLayerWGSL.includes('let dT = u - nl * dot(u, nl);'));
  assert.ok(!materialLayerWGSL.includes('abs(nl.z)'), 'brushed_metal poleBlend must not hardcode +Z');
  assert.ok(!materialLayerWGSL.includes('cross(nl, vec3f(0.0, 0.0, 1.0))'), 'brushed_metal tangent must not hardcode +Z');

  // Zero finishAxis falls back cleanly to +Z without NaN.
  assert.ok(materialLayerWGSL.includes('let aLen2 = dot(object.finishAxis.xyz, object.finishAxis.xyz);'));

  // turned (kind 4u) uses high diamond-turned anisotropy, concentric albedo modulation, and guards radial=0 at cap centers.
  assert.ok(materialLayerWGSL.includes('case 4u: { return vec3f(0.18, 0.02, 0.82); }'));
  assert.ok(materialLayerWGSL.includes('if (kind == 4u) {\n    layer.albedoScale = mix(1.0, mix(0.93, 1.06, h0), fade * k);'));
  assert.ok(materialLayerWGSL.includes('if (radLen2 > 1e-12) {'));
  assert.ok(materialLayerWGSL.includes('anisoScale = smoothstep(0.0, 0.25 * s, sqrt(radLen2));'));
  assert.ok(materialLayerWGSL.includes('if (anisoScale > 0.0 && dot(d, d) > 1e-12)'));
});

test('turned auto-centers omitted finish.origin to local bbox center across realtime & path-trace, and studio-warm RT lifts dark metal fill', () => {
  // Offset triangle with local bbox [10..20, 30..50, -4..6] -> center [15, 40, 1].
  const pos = [10, 30, -4, 20, 30, -4, 15, 50, 6];
  const offGeom = new Geometry(prepareGeometry({ positions: pos, uvs: [0, 0, 1, 0, 0.5, 1] }), owner);
  const autoTurned = new Mesh(offGeom, owner, 1, { material: { finish: { kind: 'turned', axis: [0, 1, 0], scale: 1 } } });
  const packed = new Float32Array(72);
  autoTurned.pack(packed, 0, 1);
  assert.deepEqual([...packed.slice(60, 63)], [15, 40, 1], 'realtime Mesh.pack auto-centers turned finishOrigin');
  const ptAuto = traceScene([autoTurned]);
  assert.deepEqual([...ptAuto.materials.slice(32, 35)], [15, 40, 1], 'path-trace TraceMaterial auto-centers turned finishOrigin');

  // Explicit finish.origin (including [0, 0, 0]) is preserved verbatim.
  const explicitTurned = new Mesh(offGeom, owner, 2, { material: { finish: { kind: 'turned', axis: [0, 1, 0], origin: [1, 2, 3] } } });
  explicitTurned.pack(packed, 0, 1);
  assert.deepEqual([...packed.slice(60, 63)], [1, 2, 3]);
  assert.deepEqual([...traceScene([explicitTurned]).materials.slice(32, 35)], [1, 2, 3]);
  const zeroOrigin = new Mesh(offGeom, owner, 3, { material: { finish: { kind: 'turned', origin: [0, 0, 0] } } });
  zeroOrigin.pack(packed, 0, 1);
  assert.deepEqual([...packed.slice(60, 63)], [0, 0, 0]);

  // Empty & non-finite vertex arrays fall back safely to [0, 0, 0].
  assert.deepEqual(localBboxCenter([]), [0, 0, 0]);
  assert.deepEqual(localBboxCenter([10, NaN, 2]), [0, 0, 0]);
  assert.deepEqual(localBboxCenter(pos), [15, 40, 1]);

  // api/scene.ts Scene dataCopy auto-centers inline turned material origin (omitted or non-finite) & preserves explicit origin.
  const sc = new Scene({
    frame: 'z-up',
    meshes: [
      { key: 'auto', positions: pos, material: { finish: { kind: 'turned', axis: [0, 1, 0] } } },
      { key: 'nan', positions: pos, material: { finish: { kind: 'turned', axis: [0, 1, 0], origin: [NaN, 1, 2] } } },
      { key: 'explicit', positions: pos, material: { finish: { kind: 'turned', axis: [0, 1, 0], origin: [0, 0, 0] } } },
    ],
  });
  assert.deepEqual(sc.data.meshes[0].material.finish.origin, [15, 40, 1]);
  assert.deepEqual(sc.data.meshes[1].material.finish.origin, [15, 40, 1]);
  assert.deepEqual(sc.data.meshes[2].material.finish.origin, [0, 0, 0]);

  // Setting unrelated material property or shallow-spreading material/finish preserves auto-centering (origin stays omitted).
  assert.equal(autoTurned.material.finish.origin, undefined);
  autoTurned.material = { roughness: 0.25 };
  autoTurned.pack(packed, 0, 1);
  assert.deepEqual([...packed.slice(60, 63)], [15, 40, 1]);
  assert.deepEqual([...traceScene([autoTurned]).materials.slice(32, 35)], [15, 40, 1]);
  autoTurned.material = { ...autoTurned.material, roughness: 0.35 };
  autoTurned.pack(packed, 0, 1);
  assert.deepEqual([...packed.slice(60, 63)], [15, 40, 1]);
  assert.deepEqual([...traceScene([autoTurned]).materials.slice(32, 35)], [15, 40, 1]);
  autoTurned.material = { ...autoTurned.material, finish: { ...autoTurned.material.finish, scale: 2 } };
  autoTurned.pack(packed, 0, 1);
  assert.deepEqual([...packed.slice(60, 63)], [15, 40, 1]);
  assert.deepEqual([...traceScene([autoTurned]).materials.slice(32, 35)], [15, 40, 1]);
  autoTurned.material = { finish: { kind: 'turned', origin: [5, 6, 7] } };
  autoTurned.pack(packed, 0, 1);
  assert.deepEqual([...packed.slice(60, 63)], [5, 6, 7]);
  assert.deepEqual([...traceScene([autoTurned]).materials.slice(32, 35)], [5, 6, 7]);

  // studio-warm realtime parity lifts cyclorama base + adds front wrap while leaving cad/product untouched.
  assert.ok(productStudioWGSL.includes('let skyCol = mix(vec3f(0.11, 0.107, 0.102), vec3f(0.22, 0.214, 0.205)'));
  assert.ok(productStudioWGSL.includes('let frontDir = normalize(-b.fwd * 0.88 - b.right * 0.22 + b.up * 0.42);'));
  assert.ok(productStudioWGSL.includes('let hemi = mix(vec3f(0.13, 0.126, 0.120), vec3f(0.26, 0.254, 0.244)'));
  assert.ok(productStudioWGSL.includes('let skyCol = mix(vec3f(0.10, 0.115, 0.14), vec3f(0.27, 0.30, 0.35)'), 'product preset stays unchanged');
});

test('path trace packs physical HDR emissive vec4f, guards negative/NaN, and supports wood_grain kind 15', () => {
  // Explicit emissiveColor (#ff8c2a) with HDR intensity 4.5 packs linear RGB * 4.5 into slots 48..51.
  const filament = mesh({ material: { color: '#222222', emissiveColor: '#ff8c2a', emissive: 4.5 } });
  const fallbackBase = mesh({ material: { color: '#ff0000', emissive: 2.0 } });
  const badNeg = mesh({ material: { color: '#ff8c2a', emissive: -3.0 } });
  const badNaN = mesh({ material: { color: '#ff8c2a', emissive: NaN } });
  const wood = mesh({ material: { color: '#6b4226', surfaceFinish: 'wood_grain' } });
  const p = traceScene([filament, fallbackBase, badNeg, badNaN, wood]);
  assert.equal(p.materials.length, 52 * 5);
  assert.ok(p.materials[48] > 4.0 && p.materials[49] > 0.8 && p.materials[49] < p.materials[48] && p.materials[50] < p.materials[49]);
  assert.equal(p.materials[51], 4.5);
  // Falls back to linear base color when emissiveColor is omitted.
  assert.deepEqual([...p.materials.slice(52 + 48, 52 + 52)], [2, 0, 0, 2]);
  // Negative & NaN emissive clamp safely to 0.
  assert.deepEqual([...p.materials.slice(52 * 2 + 48, 52 * 2 + 52)], [0, 0, 0, 0]);
  assert.deepEqual([...p.materials.slice(52 * 3 + 48, 52 * 3 + 52)], [0, 0, 0, 0]);
  // wood_grain registers at shader finish kind 15u with default scale 0.8, strength 0.75.
  assert.equal(p.materials[52 * 4 + 24], 15);
  assert.ok(Math.abs(p.materials[52 * 4 + 25] - 0.8) < 1e-6);
  assert.ok(Math.abs(p.materials[52 * 4 + 26] - 0.75) < 1e-6);

  assert.ok(pathTraceWGSL.includes('emissive: vec4f }'));
  assert.ok(pathTraceWGSL.includes('let emRgb = clamp(max(object.emissive.rgb, vec3f(0.0)), vec3f(0.0), vec3f(64.0));'));
  assert.ok(pathTraceWGSL.includes('radiance += throughput * emRgb;'));
  assert.ok(pathTraceWGSL.includes('let gIsEm = object.emissive.w > 0.0 && any(gEm > vec3f(0.0));'));
  assert.ok(materialLayerWGSL.includes('fn woodGrainEval(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32) -> vec2f'));
  assert.ok(materialLayerWGSL.includes('case 15u: { return vec3f(0.14, 0.04, 0.0); }'));
  assert.ok(materialLayerWGSL.includes('mix(0.54, 1.18, wd.x)'));
  assert.ok(materialLayerWGSL.includes('mix(0.14, -0.05, wd.x)'));
  assert.ok((pathTraceWGSL.match(/var<storage,/g) ?? []).length <= 8);

  // Realtime Mesh.pack writes linear HDR emissiveColor * emissive into slots 68..71 (OBJECT_BYTES = 288).
  const rtPacked = new Float32Array(72);
  filament.pack(rtPacked, 0, 1);
  assert.ok(rtPacked[68] > 4.0 && rtPacked[69] > 0.8 && rtPacked[69] < rtPacked[68] && rtPacked[70] < rtPacked[69]);
  assert.equal(rtPacked[71], 4.5);
  fallbackBase.pack(rtPacked, 0, 1);
  assert.deepEqual([...rtPacked.slice(68, 72)], [2, 0, 0, 2]);
  badNeg.pack(rtPacked, 0, 1);
  assert.deepEqual([...rtPacked.slice(68, 72)], [0, 0, 0, 0]);
  badNaN.pack(rtPacked, 0, 1);
  assert.deepEqual([...rtPacked.slice(68, 72)], [0, 0, 0, 0]);
});

test('path trace uses transparent glass shadow rays, glass pass-through denoiser guides, and energy-safe multiscatter GGX', () => {
  // Storage buffer budget stays <= 8 bindings.
  const storageMatches = pathTraceWGSL.match(/var<storage,/g) ?? [];
  assert.ok(storageMatches.length <= 8, `expected <= 8 storage buffers, got ${storageMatches.length}`);

  // Fix 1: shadowTransmittance steps through up to 10 clear transmissive dielectric glass interfaces (#6016) in both NEE paths.
  assert.ok(pathTraceWGSL.includes('fn shadowTransmittance(o: vec3f, d: vec3f, maxT: f32) -> vec3f'));
  assert.ok(pathTraceWGSL.includes('if (clearTrans >= 0.5 && rough < 0.25)'));
  assert.ok(pathTraceWGSL.includes('if (glassHits >= 10 || max(max(trans.r, trans.g), trans.b) < 0.05) { return vec3f(0.0); }'));
  assert.ok(pathTraceWGSL.includes('shadowTrans = shadowTransmittance(origin, shadow.xyz, max(shadow.w - epsilon, 0.0));'));
  assert.ok(pathTraceWGSL.includes('shadowTrans = shadowTransmittance(origin, l, max(distance - epsilon, 0.0));'));
  assert.ok(pathTraceWGSL.includes('let envTrans = shadowTransmittance(origin, es.dir, INF);'));

  // Fix 2: central denoiser guide ray passes through up to 10 clear smooth glass interfaces (#6016) so underlying surface drives guides/isFinish.
  assert.ok(pathTraceWGSL.includes('if (gClearTrans >= 0.5 && gRough0 < 0.15 && guideGlassSteps < 10)'));
  assert.ok(pathTraceWGSL.includes('object.finish.x > 0.5 || gIsEm'));

  // Fix 3: multiscattering GGX compensation wired into shared brdfLayered with bounded, energy-safe white furnace (<= 1.02).
  assert.ok(materialLayerWGSL.includes('fn ggxDirAlbedo(nov: f32, a: f32) -> f32'));
  assert.ok(materialLayerWGSL.includes('let fMs = vec3f(1.0) + clamp(f0, vec3f(0.0), vec3f(1.0)) * (1.0 / eGgx - 1.0);'));
  assert.ok(materialLayerWGSL.includes('let baseSpecScale = 1.0 - layer.coat * (1.0 - metallic) * 0.75;'));
  assert.ok(materialLayerWGSL.includes('var vis = smith(nov, nol, a);'));
  assert.ok(materialLayerWGSL.includes('let spec = dist * vis * f * fMs * baseSpecScale;'));
  assert.ok(materialLayerWGSL.includes('let specEnergy = clamp(f * fMs * baseSpecScale, vec3f(0.0), vec3f(1.0));'));
  assert.ok(materialLayerWGSL.includes('let diffuse = (vec3f(1.0) - specEnergy) * (1.0 - metallic) * base / PI;'));

  const smith = (nov, nol, a) => {
    const a2 = a * a;
    return 0.5 / Math.max(nol * Math.sqrt(nov * nov * (1 - a2) + a2) + nov * Math.sqrt(nol * nol * (1 - a2) + a2), 1e-5);
  };
  const ggxDirAlbedo = (nov, a) => {
    const mc = Math.max(0, Math.min(1, nov));
    const ac = Math.max(0, Math.min(1, a));
    const a2 = ac * ac;
    const g = (mc * ac) / (mc * mc + a2 + 1e-4);
    const e = 1 - (a2 * (0.19 + 2.42 * mc)) / (1 + 1.50 * a2 + 1.62 * mc) - 0.10 * g * (1 - 0.5 * ac);
    return Math.max(0.15, Math.min(1, e));
  };
  const integrateConductor = (nov, rough) => {
    const a = Math.max(rough * rough, 1e-4);
    const vx = Math.sqrt(Math.max(0, 1 - nov * nov)), vz = nov;
    const nU = 64, nPhi = 48;
    let ss = 0;
    for (let iu = 0; iu < nU; iu++) {
      const u = (iu + 0.5) / nU;
      const cosH = Math.sqrt((1 - u) / (1 + (a * a - 1) * u));
      const sinH = Math.sqrt(Math.max(0, 1 - cosH * cosH));
      for (let ip = 0; ip < nPhi; ip++) {
        const phi = 2 * Math.PI * (ip + 0.5) / nPhi;
        const hx = sinH * Math.cos(phi), hz = cosH;
        const voh = vx * hx + vz * hz;
        if (voh <= 0) continue;
        const lz = 2 * voh * hz - vz;
        if (lz <= 0) continue;
        ss += 4 * voh * smith(nov, lz, a) * lz / Math.max(cosH, 1e-7);
      }
    }
    const eSs = ss / (nU * nPhi);
    const eEst = ggxDirAlbedo(nov, a);
    const fMs = 1 + (1 / eEst - 1);
    return { eSs, eMs: eSs * fMs, fMs };
  };
  let maxFurnace = 0;
  for (const nov of [0.05, 0.2, 0.35, 0.5, 0.75, 1.0]) {
    for (const rough of [0.04, 0.2, 0.36, 0.6, 0.8, 1.0]) {
      const r = integrateConductor(nov, rough);
      assert.ok(Number.isFinite(r.eMs) && Number.isFinite(r.fMs));
      assert.ok(r.eMs <= 1.02, `white furnace exceeded 1.02 at nov=${nov}, rough=${rough}: ${r.eMs}`);
      if (r.eMs > maxFurnace) maxFurnace = r.eMs;
    }
  }
  const roughMetal = integrateConductor(1.0, 1.0);
  assert.ok(roughMetal.eSs < 0.35 && roughMetal.eMs >= 0.88, `expected rough metal energy recovery (>=0.88), got SS=${roughMetal.eSs}, MS=${roughMetal.eMs}`);
  const mirrorMetal = integrateConductor(1.0, 0.04);
  assert.ok(Math.abs(mirrorMetal.fMs - 1) < 0.01, `expected mirror metal fMs ~ 1.0, got ${mirrorMetal.fMs}`);
  assert.ok(maxFurnace <= 1.02);
});

test('#5845 #5846 #5847: turned auto-axis detection, brushed_metal contrast, and À-Trous finish demodulation', () => {
  const makeCylinder = (axisVec, r, h, segs = 24) => {
    const aLen = Math.hypot(...axisVec);
    const a = axisVec.map((v) => v / aLen);
    const ref = Math.abs(a[0]) > 0.7 ? [0, 1, 0] : [1, 0, 0];
    const ux = a[1] * ref[2] - a[2] * ref[1], uy = a[2] * ref[0] - a[0] * ref[2], uz = a[0] * ref[1] - a[1] * ref[0];
    const ul = Math.hypot(ux, uy, uz);
    const u = [ux / ul, uy / ul, uz / ul];
    const v = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
    const pos = [], norm = [];
    const pt = (c, rad, th) => [
      c[0] + rad * (Math.cos(th) * u[0] + Math.sin(th) * v[0]),
      c[1] + rad * (Math.cos(th) * u[1] + Math.sin(th) * v[1]),
      c[2] + rad * (Math.cos(th) * u[2] + Math.sin(th) * v[2]),
    ];
    const radDir = (th) => [
      Math.cos(th) * u[0] + Math.sin(th) * v[0],
      Math.cos(th) * u[1] + Math.sin(th) * v[1],
      Math.cos(th) * u[2] + Math.sin(th) * v[2],
    ];
    const c0 = [-0.5 * h * a[0], -0.5 * h * a[1], -0.5 * h * a[2]];
    const c1 = [0.5 * h * a[0], 0.5 * h * a[1], 0.5 * h * a[2]];
    for (let i = 0; i < segs; i++) {
      const t0 = (2 * Math.PI * i) / segs, t1 = (2 * Math.PI * (i + 1)) / segs;
      const p00 = pt(c0, r, t0), p01 = pt(c0, r, t1), p10 = pt(c1, r, t0), p11 = pt(c1, r, t1);
      const n0 = radDir(t0), n1 = radDir(t1);
      pos.push(...p00, ...p01, ...p11, ...p00, ...p11, ...p10);
      norm.push(...n0, ...n1, ...n1, ...n0, ...n1, ...n0);
      pos.push(...c1, ...p10, ...p11);
      norm.push(...a, ...a, ...a);
      pos.push(...c0, ...p01, ...p00);
      norm.push(-a[0], -a[1], -a[2], -a[0], -a[1], -a[2], -a[0], -a[1], -a[2]);
    }
    return prepareGeometry({ positions: pos, normals: norm });
  };

  const align = (u, v) => Math.abs(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]);
  // X, Y, Z discs + slender long X shaft (r=2, h=100) + tilted 45-deg cylinder
  assert.ok(align(resolveFinishAxis({ kind: 'turned' }, false, makeCylinder([1, 0, 0], 15, 12)), [1, 0, 0]) > 0.9999);
  assert.ok(align(resolveFinishAxis({ kind: 'turned' }, false, makeCylinder([0, 1, 0], 15, 12)), [0, 1, 0]) > 0.9999);
  assert.ok(align(resolveFinishAxis({ kind: 'turned' }, false, makeCylinder([0, 0, 1], 15, 12)), [0, 0, 1]) > 0.9999);
  assert.ok(align(resolveFinishAxis({ kind: 'turned' }, false, makeCylinder([1, 0, 0], 2, 100)), [1, 0, 0]) > 0.9999, 'slender shaft must still resolve axial end-cap axis');
  const tilted = [1 / Math.SQRT2, 0, 1 / Math.SQRT2];
  assert.ok(align(resolveFinishAxis({ kind: 'turned' }, false, makeCylinder(tilted, 10, 20)), tilted) > 0.9999);
  // #5976: rotational finishes (straight_knurl, knurled, diamond_knurl, radial_brush) auto-infer axis on X/Y/tilted cylinders & capless barrels
  for (const kind of ['straight_knurl', 'knurled', 'diamond_knurl', 'radial_brush']) {
    assert.ok(align(resolveFinishAxis({ kind }, false, makeCylinder([1, 0, 0], 14, 16)), [1, 0, 0]) > 0.9999, `${kind} X-axis`);
    assert.ok(align(resolveFinishAxis({ kind }, false, makeCylinder([0, 1, 0], 14, 16)), [0, 1, 0]) > 0.9999, `${kind} Y-axis`);
    assert.ok(align(resolveFinishAxis({ kind }, false, makeCylinder(tilted, 10, 20)), tilted) > 0.9999, `${kind} tilted`);
    assert.deepEqual(resolveFinishAxis({ kind, axis: [0, 1, 0] }, true, makeCylinder([1, 0, 0], 14, 16)), [0, 1, 0], `${kind} explicit axis override`);
  }
  // Capless cylindrical sleeve (zero flat cap triangles) still infers exact revolution axis via normal covariance; sphere falls back to Z.
  const makeCaplessSleeve = (axis, r, h, segs = 32) => {
    const l = Math.hypot(...axis);
    const a = axis.map((c) => c / l);
    const ref = Math.abs(a[0]) > 0.7 ? [0, 1, 0] : [1, 0, 0];
    const ux = a[1] * ref[2] - a[2] * ref[1], uy = a[2] * ref[0] - a[0] * ref[2], uz = a[0] * ref[1] - a[1] * ref[0];
    const ul = Math.hypot(ux, uy, uz);
    const u = [ux / ul, uy / ul, uz / ul];
    const v = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
    const pos = [], norm = [];
    const pt = (c, rad, th) => [
      c[0] + rad * (Math.cos(th) * u[0] + Math.sin(th) * v[0]),
      c[1] + rad * (Math.cos(th) * u[1] + Math.sin(th) * v[1]),
      c[2] + rad * (Math.cos(th) * u[2] + Math.sin(th) * v[2]),
    ];
    const radDir = (th) => [
      Math.cos(th) * u[0] + Math.sin(th) * v[0],
      Math.cos(th) * u[1] + Math.sin(th) * v[1],
      Math.cos(th) * u[2] + Math.sin(th) * v[2],
    ];
    const c0 = [-0.5 * h * a[0], -0.5 * h * a[1], -0.5 * h * a[2]];
    const c1 = [0.5 * h * a[0], 0.5 * h * a[1], 0.5 * h * a[2]];
    for (let i = 0; i < segs; i++) {
      const t0 = (2 * Math.PI * i) / segs, t1 = (2 * Math.PI * (i + 1)) / segs;
      const p00 = pt(c0, r, t0), p01 = pt(c0, r, t1), p10 = pt(c1, r, t0), p11 = pt(c1, r, t1);
      const n0 = radDir(t0), n1 = radDir(t1);
      pos.push(...p00, ...p01, ...p11, ...p00, ...p11, ...p10);
      norm.push(...n0, ...n1, ...n1, ...n0, ...n1, ...n0);
    }
    return prepareGeometry({ positions: pos, normals: norm });
  };
  assert.ok(align(resolveFinishAxis({ kind: 'straight_knurl' }, false, makeCaplessSleeve([0, 1, 0], 14, 16)), [0, 1, 0]) > 0.999);
  assert.ok(align(resolveFinishAxis({ kind: 'turned' }, false, makeCaplessSleeve([1, 0, 0], 14, 16)), [1, 0, 0]) > 0.999);

  // Explicit axis wins verbatim; non-rotational falls back to Z; empty geometry falls back to Z.
  assert.deepEqual(resolveFinishAxis({ kind: 'turned', axis: [0, 1, 0] }, true, makeCylinder([1, 0, 0], 15, 12)), [0, 1, 0]);
  assert.deepEqual(resolveFinishAxis({ kind: 'brushed_metal' }, false, makeCylinder([1, 0, 0], 15, 12)), [0, 0, 1]);
  assert.deepEqual(resolveFinishAxis({ kind: 'turned' }, false, null), [0, 0, 1]);
  assert.equal(hasExplicitFinishAxis({ kind: 'turned' }), false);
  assert.equal(hasExplicitFinishAxis({ kind: 'turned', axis: [0, 0, 0] }), false);
  assert.equal(hasExplicitFinishAxis({ kind: 'turned', axis: [0, 2, 0] }), true);

  // Shallow material spread preserves auto-axis detection on Mesh.pack and traceScene
  const owner = { alive() {}, requestRender() {}, sceneMoved() {} };
  const mesh = new Mesh(new Geometry(makeCylinder([1, 0, 0], 15, 12), owner), owner, 1, {
    material: { color: '#d8ad56', metallic: 0.94, roughness: 0.2, finish: { kind: 'turned', scale: 1, strength: 0.9 } },
  });
  assert.equal(mesh.explicitFinishAxis, false);
  assert.equal(mesh.material.finish.axis, undefined);
  mesh.material = { ...mesh.material, roughness: 0.25 };
  assert.equal(mesh.explicitFinishAxis, false);
  const packed = new Float32Array(72);
  mesh.pack(packed, 0, 1);
  assert.ok(Math.abs(packed[56]) > 0.999 && Math.abs(packed[57]) < 1e-4 && Math.abs(packed[58]) < 1e-4);
  const traced = traceScene([mesh]);
  assert.ok(Math.abs(traced.materials[28]) > 0.999 && Math.abs(traced.materials[29]) < 1e-4 && Math.abs(traced.materials[30]) < 1e-4);

  // Shader contracts for #5846 and #5847
  assert.match(materialLayerWGSL, /case 9u: \{ return vec3f\(0\.24, 0\.04, 0\.62\); \}/);
  assert.match(materialLayerWGSL, /mix\(0\.88, 1\.10, h0\)/);
  assert.match(pathTraceAtrousWGSL, /if \(isFinish && step >= 2\)/);
  assert.match(pathTraceAtrousWGSL, /center\.rgb \/ centerAlb/);
});

test('agx preserves vivid HDR emissive chroma (#5827) and studio-warm HDR caps upper-hemisphere diffuse washout (#5828)', () => {
  // Shader guards: NaN-safe pow(max(c / peak, vec3f(1e-6)), ...) and untouched midtones/neutrals below peak=1.1.
  assert.ok(outputColorWGSL.includes('if (peak <= 1.1) { return base; }'));
  assert.ok(outputColorWGSL.includes('let w = smoothstep(1.1, 3.6, peak) * sat * sat * 0.94;'));
  assert.ok(outputColorWGSL.includes('pow(max(c / peak, vec3f(1e-6)), vec3f(0.78)) * huePeak'));

  const mat3 = (cols, v) => [
    cols[0][0] * v[0] + cols[1][0] * v[1] + cols[2][0] * v[2],
    cols[0][1] * v[0] + cols[1][1] * v[1] + cols[2][1] * v[2],
    cols[0][2] * v[0] + cols[1][2] * v[1] + cols[2][2] * v[2],
  ];
  const INSET = [
    [0.842479062253094, 0.0423282422610123, 0.0423756549057051],
    [0.0784335999999992, 0.878468636469772, 0.0784336],
    [0.0792237451477643, 0.0791661274605434, 0.879142973793104],
  ];
  const OUTSET = [
    [1.19687900512017, -0.0528968517574562, -0.0529716355144438],
    [-0.0980208811401368, 1.15190312990417, -0.0980434501171241],
    [-0.0990297440797205, -0.0989611768448433, 1.15107367264116],
  ];
  const agxCurve = (x) => {
    const x2 = x * x, x4 = x2 * x2;
    return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  };
  const smoothstep = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const agxStock = (c) => {
    const lo = -12.47393, hi = 4.026069;
    const v = mat3(INSET, c).map((x) => agxCurve((Math.max(lo, Math.min(hi, Math.log2(Math.max(x, 1e-10)))) - lo) / (hi - lo)));
    return mat3(OUTSET, v).map((x) => Math.max(0, Math.min(1, Math.max(0, x) ** 2.2)));
  };
  const agx = (c) => {
    const base = agxStock(c);
    const peak = Math.max(c[0], c[1], c[2]);
    if (peak <= 1.1) return base;
    const sat = (peak - Math.min(c[0], c[1], c[2])) / Math.max(peak, 1e-6);
    const w = smoothstep(1.1, 3.6, peak) * sat * sat * 0.94;
    const huePeak = Math.max(base[0], base[1], base[2]);
    const hp = c.map((x) => Math.max(0, Math.min(1, Math.max(x / peak, 1e-6) ** 0.78 * huePeak)));
    return base.map((x, i) => x * (1 - w) + hp[i] * w);
  };
  const enc = (c) => c.map((x) => Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)));
  const hexLin = (h) => [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(1 + i, 3 + i), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });

  // Filament (#ff7a18 at 16.0) stays vivid warm amber-orange in both PT (exp=0.78) and RT (exp=1.0).
  for (const exp of [0.78, 1.0]) {
    const srgb = enc(agx(hexLin('#ff7a18').map((x) => x * 16 * exp)));
    assert.ok(srgb[0] > 240 && srgb[1] >= 150 && srgb[1] <= 195 && srgb[2] < 95, `expected amber filament at exp=${exp}, got ${srgb}`);
  }
  // VU glow (#ffb02e at 6.5) preserves warm amber chroma without clipping to butter cream.
  const vuPt = enc(agx(hexLin('#ffb02e').map((x) => x * 6.5 * 0.78)));
  assert.ok(vuPt[0] > 240 && vuPt[1] >= 175 && vuPt[1] <= 205 && vuPt[2] < 95, `expected amber VU backlight, got ${vuPt}`);
  // Neutrals, midtones, zero, and single-channel extreme emitters remain exact and NaN-free.
  assert.deepEqual(agx(hexLin('#c8a253')), agxStock(hexLin('#c8a253')));
  assert.deepEqual(agx([16, 16, 16]), agxStock([16, 16, 16]));
  for (const v of [...agx([0, 0, 0]), ...agx([16, 0, 0])]) assert.ok(Number.isFinite(v));

  // Verify studio-warm HDR upper-hemisphere diffuse irradiance (E/PI on +Z) dropped well below 4.77.
  const hdr = studioEnvironmentHdr('studio-warm', 128);
  let irrZ = 0;
  const dPhi = (2 * Math.PI) / hdr.width;
  const dTheta = Math.PI / hdr.height;
  for (let y = 0; y < hdr.height / 2; y++) {
    const theta = ((y + 0.5) / hdr.height) * Math.PI;
    const cosT = Math.cos(theta);
    const dw = Math.sin(theta) * dTheta * dPhi;
    for (let x = 0; x < hdr.width; x++) {
      irrZ += hdr.data[(y * hdr.width + x) * 4] * cosT * dw;
    }
  }
  const eOverPiZ = irrZ / Math.PI;
  assert.ok(eOverPiZ > 1.2 && eOverPiZ <= 2.6, `expected controlled studio-warm E/PI on +Z in (1.2, 2.6], got ${eOverPiZ}`);
});

test('curved sapphire dome AR film reflection attenuation, deterministic smooth-glass Fresnel split, and RT glass Fresnel alpha (#5826)', () => {
  const rtWgsl = surfaceWGSL();
  assert.match(rtWgsl, /if \(trans > 0\.3 && metallic < 0\.5\)/);
  assert.match(rtWgsl, /let arScale = 1\.0 - 0\.80 \* clamp\(layer\.film, 0\.0, 1\.0\);/);
  assert.match(rtWgsl, /let glassAlpha = clamp\(mix\(0\.025, 0\.44, glassF\)/);

  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(pathTraceWGSL, /guideGlassSteps < 10/);
  assert.match(pathTraceWGSL, /if \(layer\.film > 0\.0\)/);
  assert.match(pathTraceWGSL, /if \(sin2T < 1\.0 && transmission >= 0\.5 && layer\.rough < 0\.08\)/);
  assert.match(pathTraceWGSL, /throughput \*= \(1\.0 - fresnel\);/);
});

test('surfaceWGSL preserves oblique wood_grain via area-equivalent footprint (#5901) and pathTraceWGSL supports thin-lens aperture DoF within <= 8 storage bindings (#5884)', () => {
  const rtWgsl = surfaceWGSL();
  assert.match(rtWgsl, /let areaFp = sqrt\(length\(cross\(dpx, dpy\)\)\);/);
  assert.match(rtWgsl, /let footprint = select\(max\(length\(dpx\), length\(dpy\)\), areaFp, areaFp > 1e-9\);/);
  assert.match(materialLayerWGSL, /case 15u: \{ return vec3f\(0\.14, 0\.04, 0\.0\); \}/);

  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(pathTraceWGSL, /else if \(params\.ground\.w > 0\.0 && params\.forward\.w > 0\.0\)/);
  assert.match(pathTraceWGSL, /let focusPt = o \+ \(params\.forward\.xyz \+ offset\) \* params\.forward\.w;/);
});

test('fine bead_blasted satin anodizing (#5874), energy-conserving Airy thin-film iridescence (#5869), and distance-scaled glass offset epsilon (#5868)', () => {
  const rtWgsl = surfaceWGSL();

  // #5874: high-frequency isotropic bead-blasted grain with subtle normal depth <= 0.04
  assert.match(materialLayerWGSL, /let q = \(p \* 4\.8\) \/ s;/);
  const beadLook = /case 12u: \{ return vec3f\(([0-9.]+), ([0-9.]+), 0\.0\); \}/.exec(materialLayerWGSL);
  assert.ok(beadLook, 'missing finishLook(12u) for bead_blasted');
  assert.ok(Number(beadLook[1]) <= 0.04, `expected bead_blasted normal depth <= 0.04, got ${beadLook[1]}`);

  // #5869: Airy thin-film wired into BOTH RT and PT, filmTint bounded <= 1.0, storage bindings <= 8
  assert.match(materialLayerWGSL, /fn thinFilmAiry\(cosIIn: f32, film: f32, nBase: f32\) -> vec3f/);
  assert.match(materialLayerWGSL, /return mix\(vec3f\(1\.0\), 0\.45 \+ 0\.55 \* t,/);
  assert.match(rtWgsl, /let airyR = thinFilmAiry\(novGlass, layer\.film, 1\.52\);/);
  assert.match(rtWgsl, /return vec4f\(tintCol \* glassAlpha \+ crGlass \* glassRefl, glassAlpha\);/);
  assert.match(pathTraceWGSL, /let airyR = thinFilmAiry\(cosI, fClamped, ior\);/);
  assert.match(pathTraceWGSL, /throughput \*= \(vec3f\(1\.0\) - reflRgb\);/);
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);

  // Verify Airy formula numerically: strict [0, 1] energy conservation & chromatic hue spread at film=0.85
  const airyCpu = (cosI, film, nBase) => {
    const f = Math.min(1, Math.max(0, film));
    const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const n1 = 1.38 + (1.92 - 1.38) * sm(0.35, 0.90, f);
    const sin2I = Math.max(0, 1 - cosI * cosI);
    const cosT1 = Math.sqrt(Math.max(0, 1 - sin2I / (n1 * n1)));
    const cosT2 = Math.sqrt(Math.max(0, 1 - sin2I / (nBase * nBase)));
    const r01s = (cosI - n1 * cosT1) / Math.max(cosI + n1 * cosT1, 1e-6);
    const r12s = (n1 * cosT1 - nBase * cosT2) / Math.max(n1 * cosT1 + nBase * cosT2, 1e-6);
    const r01p = (n1 * cosI - cosT1) / Math.max(n1 * cosI + cosT1, 1e-6);
    const r12p = (nBase * cosT1 - n1 * cosT2) / Math.max(nBase * cosT1 + n1 * cosT2, 1e-6);
    const dNm = 190 + (385 - 190) * f;
    return [630, 532, 465].map((lam) => {
      const c = Math.cos((4 * Math.PI * n1 * dNm * cosT1) / lam);
      const rs = (r01s * r01s + r12s * r12s + 2 * r01s * r12s * c) / (1 + (r01s * r12s) ** 2 + 2 * r01s * r12s * c);
      const rp = (r01p * r01p + r12p * r12p + 2 * r01p * r12p * c) / (1 + (r01p * r12p) ** 2 + 2 * r01p * r12p * c);
      return 0.5 * (rs + rp);
    });
  };
  let maxChroma = 0;
  for (const film of [0.35, 0.85, 1.0]) {
    for (const cosI of [0.15, 0.4, 0.7, 0.95, 1.0]) {
      const rgb = airyCpu(cosI, film, 1.52);
      for (const ch of rgb) {
        assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1, `Airy reflectance out of [0,1]: ${ch}`);
      }
      if (film === 0.85) {
        maxChroma = Math.max(maxChroma, Math.max(...rgb) - Math.min(...rgb));
      }
    }
  }
  assert.ok(maxChroma > 0.04, `expected clear Airy iridescence chroma spread (>0.04) at film=0.85, got ${maxChroma}`);

  // #5868: distance-scaled offset epsilon, stepEps/minGuideT >= 1e-5, and refraction hemisphere guard
  assert.match(pathTraceWGSL, /let epsilon = max\(1e-4, max\(max\(max\(abs\(world\.x\), abs\(world\.y\)\), abs\(world\.z\)\), abs\(h\.t\)\) \* 4e-6\);/);
  assert.match(pathTraceWGSL, /let stepEps = max\(1e-5, abs\(h\.t\) \* 4e-6\);/);
  assert.match(pathTraceWGSL, /minGuideT = cand\.t \+ max\(1e-5, abs\(cand\.t\) \* 4e-6\);/);
  assert.match(pathTraceWGSL, /if \(dot\(refrSplit, refrSplit\) < 1e-12 \|\| dot\(gn, refrSplit\) >= 0\.0\) \{ refrSplit = refract\(d, gn, eta\); \}/);
  assert.match(pathTraceWGSL, /if \(dot\(refr, refr\) < 1e-12 \|\| dot\(gn, refr\) >= 0\.0\) \{ refr = refract\(d, gn, eta\); \}/);
});

test('#5892 #5893: FRAME_BYTES clipOutline, dot-grid packing, ghost material packing, and PT shader bindings', () => {
  assert.equal(FRAME_BYTES, 2384);
  const cam = new Camera({ position: [0, -100, 60], target: [0, 0, 0], up: [0, 0, 1] });
  const vp = cam.viewProjection(1);
  const gf = packFrame(vp, cam, [], {}, null, [640, 480, 1], { cell: 10, major: 5, fade: 200, height: -2, color: '#64748b', opacity: 0.45, style: 'dots' }, { normal: [0, 1, 0], offset: 0, cap: [0.2, 0.2, 0.2], planes: [{ normal: [0, 1, 0], offset: 0 }], outline: [0.23, 0.51, 0.96], outlineWidth: 3 });
  assert.equal(gf.length, 596);
  assert.equal(gf[241], -5, 'dot grid packs negative major in grid.y');
  assert.ok(Math.abs(gf[592] - linear([0.23, 0.51, 0.96])[0]) < 1e-5 && Math.abs(gf[595] - 3) < 1e-5, 'clipOutline packs linear RGB + width at end of Frame');

  // Ghost material packing in TraceMaterial (params.w = 2, stride 52 floats) and RT pick.z bit 2 (4).
  const ghostMesh = mesh({ material: { color: '#cbd5e1', opacity: 0.14, ghost: true } });
  const solidMesh = mesh({ material: { color: '#ef4444', roughness: 0.3 } });
  const packed = traceScene([ghostMesh, solidMesh]);
  assert.equal(packed.materials.length, 104, 'TraceMaterial stride must stay 52 floats');
  assert.equal(packed.materials[23], 2, 'ghost material packs params.w = 2');
  assert.equal(packed.materials[52 + 23], 0, 'opaque material keeps params.w = 0');
  const rtBuf = new Float32Array(OBJECT_BYTES / 4);
  ghostMesh.pack(rtBuf, 0, 1);
  assert.equal(new Uint32Array(rtBuf.buffer)[42] & 4, 4, 'ghost mesh sets pick.z bit 2');
  solidMesh.pack(rtBuf, 0, 2);
  assert.equal(new Uint32Array(rtBuf.buffer)[42] & 4, 0, 'non-ghost mesh leaves pick.z bit 2 clear');

  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(pathTraceWGSL, /surfaceSkipGhost\(o, d, primaryPass\)/);
  assert.match(pathTraceWGSL, /fn floorDotsOverlay/);
  assert.match(pathTraceWGSL, /params\.clipOutline\.w > 0\.0/);
  assert.match(surfaceWGSL(), /\(object\.pick\.z & 4u\) != 0u/);
  assert.match(surfaceWGSL(undefined, true), /frame\.clipOutline\.w > 0\.0/);
});

test('PathTraceSession HDR emissive bloom strictly zero below L=2.0 and studio-warm -Y front metal fill (#5965)', () => {
  // Transport shader keeps <= 8 storage bindings untouched.
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(pathTraceBloomExtractWGSL, /fn bloomBright\(c: vec3f\) -> vec3f/);
  assert.match(pathTraceBloomBlurWGSL, /const BW = array<f32, 5>/);
  assert.match(pathTraceDisplayWGSL, /sampleBloomTight\(uv, bloomMeta\.xy\) \* 0\.55 \+ sampleBloomWide\(uv, bloomMeta\.xy\) \* 0\.45/);

  // Verify soft-knee bloom math numerically: strictly 0 for L <= 2.0 (white furnace 1.0 & non-emissive surfaces).
  const bloomBright = (peak, threshold = 2.6, knee = 0.60) => {
    const soft = Math.min(2 * knee, Math.max(0, peak - threshold + knee));
    const w = Math.max((soft * soft) / (4 * knee + 1e-5), peak - threshold) / Math.max(peak, 1e-5);
    return Math.min(12, peak * Math.max(w, 0));
  };
  assert.equal(bloomBright(0.0), 0);
  assert.equal(bloomBright(1.0), 0);
  assert.equal(bloomBright(1.99), 0);
  assert.ok(bloomBright(9.36) > 6.5, `expected strong bloom excess on filament HDR 9.36, got ${bloomBright(9.36)}`);

  // Verify studio-warm HDR -Y front fill is lifted while +Z irradiance stays controlled in (1.2, 2.6].
  const hdr = studioEnvironmentHdr('studio-warm', 256);
  const dPhi = (2 * Math.PI) / hdr.width;
  const dTheta = Math.PI / hdr.height;
  let irrZ = 0;
  let irrNY = 0;
  for (let y = 0; y < hdr.height; y++) {
    const theta = ((y + 0.5) / hdr.height) * Math.PI;
    const dw = Math.sin(theta) * dTheta * dPhi;
    const dz = Math.cos(theta);
    const sinT = Math.sin(theta);
    for (let x = 0; x < hdr.width; x++) {
      const az = ((x + 0.5) / hdr.width) * 2 * Math.PI - Math.PI;
      const r = hdr.data[(y * hdr.width + x) * 4];
      if (dz > 0) irrZ += r * dz * dw;
      const nY = -sinT * Math.sin(az);
      if (nY > 0) irrNY += r * nY * dw;
    }
  }
  const eZ = irrZ / Math.PI;
  const eNY = irrNY / Math.PI;
  assert.ok(eZ > 1.2 && eZ <= 2.6, `expected controlled studio-warm E/PI (+Z) in (1.2, 2.6], got ${eZ}`);
  assert.ok(eNY > 1.2, `expected luminous studio-warm E/PI (-Y) front fill > 1.2, got ${eNY}`);

  // Non-finite / +Inf WGSL guard prevents Inf/Inf = NaN across the 4-pass separable blur.
  assert.match(pathTraceBloomExtractWGSL, /fn sanitizeHdr\(c: vec3f\) -> vec3f/);
  assert.match(pathTraceBloomExtractWGSL, /let cSafe = sanitizeHdr\(c\);/);
  assert.match(pathTraceBloomExtractWGSL, /sanitizeHdr\(s\.rgb \/ s\.a \* bp\.exposure\)/);
  assert.match(pathTraceBloomExtractWGSL, /c < vec3f\(1e30\)/);
});

test('PathTraceSession.create sanitizes non-finite NaN/Infinity env.bloom parameters (#5983)', async (t) => {
  const createdBuffers = [];
  const res = (kind, desc) => {
    const data = kind === 'buffer' ? new ArrayBuffer(desc.size) : null;
    const item = { kind, label: desc.label, data, destroy() {}, createView() { return { texture: this }; } };
    if (kind === 'buffer') createdBuffers.push(item);
    return item;
  };
  const fakeDevice = {
    limits: { maxTextureDimension2D: 4096, maxTextureArrayLayers: 256, maxBufferSize: 1 << 24, maxStorageBufferBindingSize: 1 << 24 },
    pushErrorScope() {},
    popErrorScope: async () => null,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (d) => res('buffer', d),
    createTexture: (d) => res('texture', d),
    createBindGroup: (d) => d,
    queue: {
      writeBuffer(buf, off, data) {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        new Uint8Array(buf.data).set(bytes, off);
      },
      writeTexture() {},
    },
  };
  const owner = { requestRender() {}, sceneMoved() {} };
  const geom = new Geometry(prepareGeometry({ positions: [0, 0, 0, 2, 0, 0, 0, 2, 0] }), owner);
  const session = await PathTraceSession.create(fakeDevice, {
    meshes: [new Mesh(geom, owner, 1, {})],
    camera: new Camera({ position: [0, 0, 5], target: [0, 0, 0] }),
    environment: { bloom: { strength: Number.NaN, threshold: Number.POSITIVE_INFINITY, knee: Number.NEGATIVE_INFINITY } },
    lights: [],
    background: null,
    width: 4,
    height: 4,
    clipped: false,
  }, {}, () => {});
  t.after(() => session.dispose());
  const bloomBuf = createdBuffers.find((b) => b.label === 'trace bloom extract params');
  assert.ok(bloomBuf, 'expected trace bloom extract params buffer');
  const floats = new Float32Array(bloomBuf.data);
  assert.equal(floats[4], Math.fround(2.6), 'non-finite threshold must fall back to 2.6');
  assert.equal(floats[5], Math.fround(0.60), 'non-finite knee must fall back to 0.60');
  const outBuf = createdBuffers.find((b) => b.label === 'trace tone/grading');
  assert.ok(outBuf, 'expected trace tone/grading buffer');
  const outFloats = new Float32Array(outBuf.data);
  assert.ok(Number.isFinite(outFloats[64]), 'non-finite bloom strength must sanitize cleanly');
  assert.equal(outFloats[64], Math.fround(0.55));
});

test('WebGPU PT & RT PBR Wave 5 contracts (#6015, #6016, #6017, #6021, #6022, #6030)', async (t) => {
  // #6015: PathTraceShadowCatcher packs explicit world floor normal (default +Z, independent of tilted camera.up) + 2-tier contact core + glass transmittance.
  const createdBuffers = [];
  const res = (kind, desc) => {
    const data = kind === 'buffer' ? new ArrayBuffer(desc.size) : null;
    const item = { kind, label: desc.label, data, destroy() {}, createView() { return { texture: this }; } };
    if (kind === 'buffer') createdBuffers.push(item);
    return item;
  };
  const fakeDevice = {
    limits: { maxTextureDimension2D: 2048, maxTextureArrayLayers: 64, maxBufferSize: 16_000_000, maxStorageBufferBindingSize: 16_000_000 },
    pushErrorScope() {},
    async popErrorScope() { return null; },
    createShaderModule: () => ({ async getCompilationInfo() { return { messages: [] }; } }),
    createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (d) => res('buffer', d),
    createTexture: (d) => res('texture', d),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer(buf, off, data) {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        new Uint8Array(buf.data).set(bytes, off);
      },
      writeTexture() {},
    },
  };
  const owner = { requestRender() {}, sceneMoved() {} };
  const geom = new Geometry(prepareGeometry({ positions: [0, 0, 0, 100, 0, 0, 0, 100, 0] }), owner);
  const tiltedCam = new Camera({ position: [0, -100, 103.5], target: [0, 0, 0], up: [0, 0.719, 0.695] });
  const snapshot = {
    meshes: [new Mesh(geom, owner, 1, {})],
    camera: tiltedCam,
    environment: {},
    lights: [],
    background: null,
    width: 4,
    height: 4,
    clipped: false,
  };
  const session = await PathTraceSession.create(fakeDevice, snapshot, { shadowCatcher: { height: -0.02, opacity: 0.54, radius: 200 } }, () => {});
  t.after(() => session.dispose());
  const paramsBuf = createdBuffers.find((b) => b.label === 'trace camera');
  assert.ok(paramsBuf, 'expected trace camera uniform buffer');
  const pf = new Float32Array(paramsBuf.data);
  assert.equal(pf.length, 96, 'trace camera uniform block must pack 96 floats including catcherNormal and backdrop');
  // catcherNormal at floats [88..90] must be world [0, 0, 1] despite tilted camera.up = [0, 0.719, 0.695]!
  assert.ok(Math.abs(pf[88]) < 1e-6 && Math.abs(pf[89]) < 1e-6 && Math.abs(pf[90] - 1) < 1e-6, `expected world +Z catcherNormal, got [${pf[88]}, ${pf[89]}, ${pf[90]}]`);
  assert.ok(pf[91] >= 4.0, `expected contactCoreDist >= 4.0 mm, got ${pf[91]}`);
  // Custom non-Z floor normal (Y-up, unnormalized) derives default center along normal * height and keyDir fallback along normal (#6015 R2).
  createdBuffers.length = 0;
  const sessionY = await PathTraceSession.create(fakeDevice, snapshot, { shadowCatcher: { height: -5, opacity: 0, normal: [0, 2, 0], keyDir: [0, 0, 0] } }, () => {});
  t.after(() => sessionY.dispose());
  const pfY = new Float32Array(createdBuffers.find((b) => b.label === 'trace camera').data);
  assert.ok(Math.abs(pfY[88]) < 1e-6 && Math.abs(pfY[89] - 1) < 1e-6 && Math.abs(pfY[90]) < 1e-6, `expected normalized Y-up catcherNormal [0,1,0], got [${pfY[88]}, ${pfY[89]}, ${pfY[90]}]`);
  assert.ok(Math.abs(pfY[68]) < 1e-6 && Math.abs(pfY[69] + 5) < 1e-6 && Math.abs(pfY[70]) < 1e-6, `expected Y-up default catcherCenter [0,-5,0], got [${pfY[68]}, ${pfY[69]}, ${pfY[70]}]`);
  assert.ok(Math.abs(pfY[76]) < 1e-6 && Math.abs(pfY[77] - 1) < 1e-6 && Math.abs(pfY[78]) < 1e-6, `expected Y-up zero-keyDir fallback [0,1,0], got [${pfY[76]}, ${pfY[77]}, ${pfY[78]}]`);
  assert.equal(pfY[65], 0, 'expected opacity=0 packed cleanly');
  // Reject invalid shadowCatcher.normal (zero vector or non-finite).
  await assert.rejects(
    PathTraceSession.create(fakeDevice, snapshot, { shadowCatcher: { height: 0, normal: [0, 0, 0] } }, () => {}),
    /Invalid path trace shadowCatcher parameters/,
  );
  await assert.rejects(
    PathTraceSession.create(fakeDevice, snapshot, { shadowCatcher: { height: 0, normal: [0, Number.NaN, 1] } }, () => {}),
    /Invalid path trace shadowCatcher parameters/,
  );

  assert.match(pathTraceWGSL, /catcherNormal: vec4f/);
  assert.match(pathTraceWGSL, /let upN = normalize\(params\.catcherNormal\.xyz\);/);
  assert.match(pathTraceWGSL, /let contactDist = max\(params\.catcherNormal\.w, 1e-3\);/);
  assert.match(pathTraceWGSL, /let contactOpacity = clamp\(params\.catcher\.y \* 1\.62, 0\.0, 0\.92\);/);
  assert.match(pathTraceWGSL, /let aoTrans = shadowTransmittance\(fo, aoDir, INF\);/);
  assert.match(pathTraceWGSL, /let keyTrans = shadowTransmittance\(fo, kDir, INF\);/);

  // #6016: nested dielectric glass raises glassHits cap to 10 + throughput floor + dedicated transSteps budget within <= 8 storage bindings.
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(pathTraceWGSL, /if \(glassHits >= 10 \|\| max\(max\(trans\.r, trans\.g\), trans\.b\) < 0\.05\)/);
  assert.match(pathTraceWGSL, /guideGlassSteps < 10/);
  assert.match(pathTraceWGSL, /if \(transSteps < 12u\) \{ transSteps\+\+; \} else \{ bounce\+\+; \}/);

  // #6017: leather_grain crevice albedo/roughness/normal depth & wood_grain open-pore normal relief.
  assert.match(materialLayerWGSL, /case 11u: \{ return vec3f\(0\.72, 0\.10, 0\.0\); \}/);
  assert.match(materialLayerWGSL, /mix\(0\.74, 1\.10, tone\)/);
  assert.match(materialLayerWGSL, /mix\(0\.24, -0\.09,/);
  assert.match(materialLayerWGSL, /case 15u: \{ return vec3f\(0\.14, 0\.04, 0\.0\); \}/);

  // #6021 & #6016: studio-warm HDR preserves negative-fill valley at tabletop +Z mirror ray (az=126, el=36),
  // bright flanking rim strips (~az=88, ~az=162), warm-white floor bounce (>= 0.28), and clear -Y vertical wall cone.
  const hdrWarm = studioEnvironmentHdr('studio-warm', 256);
  const sampleHdr = (azDeg, elDeg) => {
    const u = ((azDeg + 180) % 360) / 360;
    const v = (90 - elDeg) / 180;
    const x = Math.min(hdrWarm.width - 1, Math.max(0, Math.floor(u * hdrWarm.width)));
    const y = Math.min(hdrWarm.height - 1, Math.max(0, Math.floor(v * hdrWarm.height)));
    return hdrWarm.data[(y * hdrWarm.width + x) * 4];
  };
  const valleyVal = sampleHdr(126, 36);
  const flankL = sampleHdr(88, 34);
  const flankR = sampleHdr(162, 36);
  const floorBounce = sampleHdr(0, -75);
  const wallMirrorNY = sampleHdr(-90, -46);
  assert.ok(valleyVal < 0.15, `expected dark negative-fill valley at (az=126, el=36) < 0.15, got ${valleyVal}`);
  assert.ok(flankL > 4.0 && flankR > 4.0, `expected bright flanking strips (>4.0) at az=88 (${flankL}) and az=162 (${flankR})`);
  assert.ok(floorBounce >= 0.28, `expected studio-warm floor warm-white bounce >= 0.28, got ${floorBounce}`);
  assert.ok(wallMirrorNY < 1.0, `expected -Y vertical wall mirror cone (-90, -46) clear of bright glare (<1.0), got ${wallMirrorNY}`);

  // #6022: WebGPU RT surface.ts includes frosted acrylic roughness scattering in glassAlpha and tintCol.
  const rtWgsl = surfaceWGSL();
  assert.match(rtWgsl, /let frost = smoothstep\(0\.08, 0\.55, roughness\) \* trans;/);
  assert.match(rtWgsl, /\+ frost \* 0\.54, 0\.02, 0\.82\)/);
  assert.match(rtWgsl, /let tintCol = base \* \(\(1\.0 - trans\) \* 0\.35 \+ frostScatter\);/);

  // #6030: straight_knurl computes physical radius-aware ribCount from circumference 2*PI*R and pitch s with band-limited actualPitch.
  assert.match(materialLayerWGSL, /fn straightKnurlEval\(local: vec3f, nl: vec3f, a: vec3f, o: vec3f, s: f32, footprint: f32\) -> vec4f/);
  assert.match(materialLayerWGSL, /let rawRibs = select\(64\.0 \/ max\(s, 0\.2\), circ \/ max\(s \* 2\.5, 0\.2\), R > 1e-3\);/);
  assert.match(materialLayerWGSL, /let ribCount = floor\(clamp\(rawRibs, 16\.0, 240\.0\) \+ 0\.5\);/);
  assert.match(materialLayerWGSL, /let actualPitch = select\(max\(s \* 2\.5, 0\.2\), circ \/ ribCount, R > 1e-3\);/);

  // #6054: WebGPU RT turned (kind 4u) uses max screen derivative + pre-Nyquist fade (0.18..0.44) & restrains warm-studio AR sapphire glare.
  assert.match(materialLayerWGSL, /let b1 = select\(band\(1\.0, fp\), 1\.0 - smoothstep\(0\.18, 0\.44, fp\), kind == 4u\);/);
  assert.match(materialLayerWGSL, /1\.0 - smoothstep\(0\.18, 0\.44, fp\), kind == 4u\);/);
  assert.match(rtWgsl, /let maxFp = max\(length\(dpx\), length\(dpy\)\);/);
  assert.match(rtWgsl, /let finishKind = u32\(object\.finish\.x \+ 0\.5\) & 31u;/);
  assert.match(rtWgsl, /let finishFp = select\(footprint, maxFp, finishKind == 4u \|\| finishKind == 8u\);/);
  assert.match(rtWgsl, /if \(warmStudioStyle\(\)\) \{ crGlass \*= mix\(0\.24, 1\.0, frost\); \}/);
});

test('WebGPU PT/RT micro-crevice engrave visibility (#5875) and studio-warm chrome negative-fill + azimuth rotation (#6098)', () => {
  // #5875 PT: bounded BVH micro-crevice probe deepens enclosed narrow grooves without touching flat/convex/emissive/glass surfaces, within <= 8 storage bindings.
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(pathTraceWGSL, /fn closestT\(o: vec3f, d: vec3f, minT: f32, maxT: f32\) -> Hit/);
  assert.match(pathTraceWGSL, /fn creviceProbe\(o: vec3f, d: vec3f, gn: vec3f, maxT: f32\) -> f32/);
  assert.match(pathTraceWGSL, /fn microCreviceOcc\(origin: vec3f, gn: vec3f, maxT: f32\) -> f32/);
  assert.match(pathTraceWGSL, /if \(m\.params\.w > 1\.5 \|\| m\.normalScale\.z > 0\.5\) \{ return 0\.0; \}/);
  assert.match(pathTraceWGSL, /let wallK = 1\.0 - smoothstep\(0\.35, 0\.72, dot\(hitGn, gn\)\);/);
  assert.match(pathTraceWGSL, /if \(bounce == 0u && !isEmissiveHit\)/);

  // #5875 RT: outputWGSL (both 1x and MSAA) includes opposing-pair microCreviceDepthAo inside occlusion().
  for (const ms of [false, true]) {
    const outSrc = outputWGSL(ms);
    assert.match(outSrc, /fn microCreviceDepthAo\(p: vec2i, P: vec3f, n: vec3f, maxDepth: f32, maxPx: f32\) -> f32/);
    assert.match(outSrc, /let creviceAo = 1\.0 - crevice \* min\(0\.76, output\.ao\.y \* 1\.35\);/);
  }

  // #6098: studio-warm HDR carves vertical negative-fill black scrims (< 0.035) flanking bright specular strips (> 3.5) around the horizon.
  const hdr = studioEnvironmentHdr('studio-warm', 256);
  const sampleAt = (env, azDeg, elDeg) => {
    const u = (((azDeg + 180) % 360) + 360) % 360 / 360;
    const v = (90 - elDeg) / 180;
    const x = Math.min(env.width - 1, Math.max(0, Math.floor(u * env.width)));
    const y = Math.min(env.height - 1, Math.max(0, Math.floor(v * env.height)));
    return env.data[(y * env.width + x) * 4];
  };
  for (const [az, el] of [[-52, -10], [42, -10], [142, -8], [-158, -10]]) {
    const dark = sampleAt(hdr, az, el);
    assert.ok(dark < 0.035, `expected negative-fill black flag < 0.035 at (${az}, ${el}), got ${dark}`);
  }
  for (const [az, el] of [[82, -8], [-96, -8], [4, -8]]) {
    const bright = sampleAt(hdr, az, el);
    assert.ok(bright > 3.5, `expected vertical specular strip > 3.5 at (${az}, ${el}), got ${bright}`);
  }
  const flagDark = sampleAt(hdr, -52, -10);
  const stripBright = sampleAt(hdr, -96, -8);
  assert.ok(stripBright / Math.max(flagDark, 1e-4) > 150, `expected >150:1 vertical chrome horizon dynamic range, got ${stripBright / flagDark}`);

  // #6098: azimuthOffsetDeg orbits studio-warm HDR cleanly and sanitizes non-finite inputs.
  const hdrRot = studioEnvironmentHdr('studio-warm', 256, 45);
  assert.ok(Math.abs(sampleAt(hdrRot, -52 + 45, -10) - flagDark) < 0.01, 'azimuthOffsetDeg=+45 shifts negative-fill flag by +45 deg');
  assert.ok(Math.abs(sampleAt(hdrRot, -96 + 45, -8) - stripBright) < 0.15, 'azimuthOffsetDeg=+45 shifts vertical specular strip by +45 deg');
  const hdrNan = studioEnvironmentHdr('studio-warm', 64, Number.NaN);
  assert.ok(hdrNan.data.every(Number.isFinite), 'non-finite azimuthOffsetDeg falls back cleanly to 0');

  // #6098 R2: periodic azimuth wrapping across >= 360 and <= -360 degrees produces exact bit-identical HDR buffers.
  const hdrBase64 = studioEnvironmentHdr('studio-warm', 64, 0);
  for (const off of [360, 720, -360, -720]) {
    const hdrWrapped = studioEnvironmentHdr('studio-warm', 64, off);
    let maxDiff = 0;
    for (let i = 0; i < hdrBase64.data.length; i++) {
      const d = Math.abs(hdrBase64.data[i] - hdrWrapped.data[i]);
      if (d > maxDiff) maxDiff = d;
    }
    assert.equal(maxDiff, 0, `expected azimuthOffsetDeg=${off} to wrap identically to 0 (maxDiff=${maxDiff})`);
  }

  // #6098: wood_grain centers evaluation on per-body finishOrigin (p - o / local - o).
  assert.match(materialLayerWGSL, /woodGrainEval\(p - o, nl, a, s, fp\)/);
  assert.match(materialLayerWGSL, /woodGrainEvalMapped\(local - o, nl, a, s, fp, mappingMode\)/);
});

test('Rounded-edge micro-bevel normal shader (edgeBevelMm) packing, clamping, PT/RT WGSL & --no-ao safety (#6098)', async (t) => {
  // Material sanitization: clamps [0, 1.5] and guards NaN/Infinity.
  assert.equal(materialOf({}).edgeBevelMm, 0);
  assert.equal(materialOf({ edgeBevelMm: 0.5 }).edgeBevelMm, 0.5);
  assert.equal(materialOf({ edgeBevelMm: 4.2 }).edgeBevelMm, 1.5);
  assert.equal(materialOf({ edgeBevelMm: -0.3 }).edgeBevelMm, 0);
  assert.equal(materialOf({ edgeBevelMm: Number.NaN }).edgeBevelMm, 0);
  assert.equal(materialOf({ edgeBevelMm: Infinity }).edgeBevelMm, 0);

  // traceScene packs per-material edgeBevelMm into tex.w upper bits without changing TraceMaterial 52-float stride.
  const m0 = mesh({ material: { color: '#888888' } });
  const mBevel = mesh({ material: { color: '#888888', edgeBevelMm: 0.65 } });
  const ts0 = traceScene([m0]);
  const tsB = traceScene([mBevel]);
  assert.equal(ts0.materials.length, 52);
  assert.equal(tsB.materials.length, 52);
  assert.equal(ts0.materials[39] >>> 4, 0);
  assert.equal(tsB.materials[39] >>> 4, 650);
  assert.equal(tsB.materials[39] & 3, 0);

  // PathTraceSession packs scene-level edgeBevelMm into params.upAxis.w (f[35]) and preserves it across setCamera().
  const createdBuffers = [];
  const res = (kind, desc) => {
    const data = kind === 'buffer' ? new ArrayBuffer(desc.size) : null;
    const item = { kind, label: desc.label, data, destroy() {}, createView() { return { texture: this }; } };
    if (kind === 'buffer') createdBuffers.push(item);
    return item;
  };
  const fakeDevice = {
    limits: { maxTextureDimension2D: 2048, maxTextureArrayLayers: 64, maxBufferSize: 16_000_000, maxStorageBufferBindingSize: 16_000_000 },
    pushErrorScope() {},
    async popErrorScope() { return null; },
    createShaderModule: () => ({ async getCompilationInfo() { return { messages: [] }; } }),
    createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (d) => res('buffer', d),
    createTexture: (d) => res('texture', d),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer(buf, off, data) {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        new Uint8Array(buf.data).set(bytes, off);
      },
      writeTexture() {},
    },
  };
  const cam = new Camera({ position: [50, -50, 40], target: [0, 0, 0], up: [0, 0, 1] });
  const snapshot = { meshes: [m0], camera: cam, environment: { edgeBevelMm: 0.75 }, lights: [], background: null, width: 4, height: 4, clipped: false };
  const session = await PathTraceSession.create(fakeDevice, snapshot, {}, () => {});
  t.after(() => session.dispose());
  const paramsBuf = createdBuffers.find((b) => b.label === 'trace camera');
  assert.equal(new Float32Array(paramsBuf.data)[35], Math.fround(0.75));
  await session.setCamera({ position: [60, -40, 30], target: [0, 0, 0], up: [0, 0, 1] });
  assert.equal(new Float32Array(paramsBuf.data)[35], Math.fround(0.75), 'setCamera must preserve edgeBevelMm in params.upAxis.w');

  // RT packOutput & computeOcclusionFrame support edgeBevelMm even with ambientOcclusion: false (--no-ao).
  const sceneBox = { min: [-10, -10, 0], max: [10, 10, 20] };
  assert.equal(computeOcclusionFrame({ ambientOcclusion: false }, cam, sceneBox, 1.33, 480), null);
  const occNoAo = computeOcclusionFrame({ ambientOcclusion: false, edgeBevelMm: 0.5 }, cam, sceneBox, 1.33, 480);
  assert.ok(occNoAo !== null, 'computeOcclusionFrame must supply invProj/pixelsPerUnit when edgeBevelMm > 0 even with AO disabled');
  const outBuf = new Float32Array(packOutput({ ambientOcclusion: false, edgeBevelMm: 0.5 }, [], 2, null, occNoAo));
  const o = 4 + MAX_OUTLINES * 4;
  assert.equal(outBuf[o + 25], 0, 'AO strength must stay 0 when ambientOcclusion is false');
  assert.equal(outBuf[o + 55], Math.fround(0.5), 'edgeBevelMm must pack into output.contactK.w');
  assert.ok(outBuf[o + 26] > 0, 'pixelsPerUnit must be populated for edgeBevelRim');

  // WGSL shader contracts: <= 8 storage bindings, preserves rng, guards grazing normals, no reserved keyword `target`.
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(pathTraceWGSL, /fn roundedEdgeNormal\(world: vec3f, gn: vec3f, n: vec3f, v: vec3f, matIdx: u32, r: f32, determ: bool\) -> vec3f/);
  assert.match(pathTraceWGSL, /let rng0 = rng;/);
  assert.match(pathTraceWGSL, /rng = rng0;/);
  assert.match(pathTraceWGSL, /if \(!diffHit \|\| dot\(nSum, nSum\) < 1e-8\) \{ return n; \}/);
  assert.match(pathTraceWGSL, /if \(dot\(bn, gn\) < 0\.25\) \{ bn = normalize\(bn \+ gn \* \(0\.25 - dot\(bn, gn\)\)\); \}/);
  assert.match(pathTraceWGSL, /if \(dot\(bn, v\) < 0\.06\)/);
  for (const ms of [false, true]) {
    const outSrc = outputWGSL(ms);
    assert.match(outSrc, /fn edgeBevelRim\(p: vec2i, d: f32, lin: vec3f\) -> vec3f/);
    assert.match(outSrc, /let convex = smoothstep\(0\.0, 0\.05 \* bm, -dot\(n, diff\)\);/);
    assert.match(outSrc, /if \(edgeW <= 0\.01 \|\| dot\(nSum, nSum\) < 1e-8\) \{ return lin; \}/);
    assert.match(outSrc, /if \(output\.contactK\.w > 0\.0 && d > 0\.0\) \{ lin = edgeBevelRim\(p, d, lin\); \}/);
  }
});

test('WebGPU PT/RT vertical flat-glass negative-fill (#6116), -Y turned brass butterfly & +Z/-Y alu parity (#6117), and PT sliver normal guard (#6115)', () => {
  // #6116: studio-warm HDR keeps -Y vertical flat glass reflection cones in deep negative fill (< 0.05 linear)
  // across iso (-135,-27), ny19 rotated (-45,-19), ny19 unrotated (-90,-19), and hero34 (-115,-22),
  // while keeping +Z OLED iso reflection (135,27) < 0.10.
  const hdr = studioEnvironmentHdr('studio-warm', 256);
  const sampleAt = (azDeg, elDeg) => {
    const u = ((((azDeg + 180) % 360) + 360) % 360) / 360;
    const v = (90 - elDeg) / 180;
    const x = Math.min(hdr.width - 1, Math.max(0, Math.floor(u * hdr.width)));
    const y = Math.min(hdr.height - 1, Math.max(0, Math.floor(v * hdr.height)));
    return hdr.data[(y * hdr.width + x) * 4];
  };
  for (const [az, el, label] of [
    [-135, -27, 'iso -Y glass'],
    [-45, -19, 'ny19 rotated -Y glass'],
    [-90, -19, 'ny19 unrotated -Y glass'],
    [-115, -22, 'hero34 -Y glass'],
  ]) {
    const val = sampleAt(az, el);
    assert.ok(val < 0.05, `expected dark negative fill < 0.05 for ${label} at (${az}, ${el}), got ${val}`);
  }
  assert.ok(sampleAt(135, 27) < 0.10, `expected +Z OLED iso mirror (135, 27) < 0.10, got ${sampleAt(135, 27)}`);

  // #6117 + #6145: studio-warm HDR places vertical -Y turned-brass butterfly accents (> 5.0 linear) above & below
  // the dark flat-glass mirror cones, and relocates the +Z satin fill strip from (135, 16.5) to off-zenith (135, 58)
  // so low-elevation +Z OLED glass stays in deep negative fill (< 0.05) while preserving +Z >= -Y aluminum parity.
  for (const [az, el] of [[-45, 16], [-45, -41], [-135, 4], [-135, -46]]) {
    const accent = sampleAt(az, el);
    assert.ok(accent > 5.0, `expected vertical -Y turned-brass butterfly accent > 5.0 at (${az}, ${el}), got ${accent}`);
  }
  assert.ok(sampleAt(135, 16.5) < 0.05, `expected dark negative fill < 0.05 at (135, 16.5) for +Z OLED glass, got ${sampleAt(135, 16.5)}`);
  assert.ok(sampleAt(135, 58) > 4.0, `expected off-zenith +Z satin fill strip > 4.0 at (135, 58), got ${sampleAt(135, 58)}`);

  // #6117 RT: productStudioWGSL balances overhead strip/kick above restrained front/bounce wrap for +Z >= -Y parity.
  assert.match(productStudioWGSL, /vec3f\(1\.0, 0\.992, 0\.975\) \* 4\.8 \* softboxPanel/);
  assert.match(productStudioWGSL, /vec3f\(1\.02, 0\.99, 0\.94\) \* 1\.15 \* softboxPanel/);
  assert.match(productStudioWGSL, /vec3f\(1\.04, 0\.99, 0\.92\) \* 1\.35 \* softboxPanel/);

  // #6116 PT denoiser: 3-tier guideAlb.a encodes glass-back surfaces at 0.5 for tight albedoSigma (0.025)
  // without albedo demodulation (avoiding dark-mask 33x variance amplification) while keeping multi-step smoothing.
  assert.match(pathTraceWGSL, /let gTag = select\(select\(0\.0, 0\.5, guideGlassSteps > 0\), 1\.0, object\.finish\.x > 0\.5 \|\| gIsEm\);/);
  assert.match(pathTraceAtrousWGSL, /let isFinish = guideA\.a > 0\.75;/);
  assert.match(pathTraceAtrousWGSL, /let isGlassBack = guideA\.a > 0\.25 && !isFinish;/);
  assert.match(pathTraceAtrousWGSL, /let effAlbSigma = select\(albedoSigma, 0\.025, isGlassBack\);/);
  assert.match(pathTraceAtrousWGSL, /let centerFilt = select\(center\.rgb, center\.rgb \/ centerAlb, isFinish\);/);
  assert.match(pathTraceAtrousWGSL, /let outRgb = select\(resolved, resolved \* centerAlb, isFinish\);/);

  // #6115 PT sliver-triangle geometric normal guard: Metal-safe non-zero denominators, planar sliver fallback, <= 8 storage bindings.
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(pathTraceWGSL, /fn safeRawGeoNormal\(triIdx: u32, bary: vec3f\) -> vec3f/);
  assert.match(pathTraceWGSL, /let sin2 = c2 \/ max\(dot\(e1, e1\) \* dot\(e2, e2\), 1e-30\);/);
  assert.match(pathTraceWGSL, /let useVertN = hasN && \(sin2 < 1e-6 \|\| c2 <= 1e-20 \|\| \(planarVerts && sin2 < 1e-2\)\);/);
  assert.match(pathTraceWGSL, /let cUnit = select\(vec3f\(0\.0, 0\.0, 1\.0\), c \* inverseSqrt\(max\(c2, 1e-30\)\), c2 > 1e-30\);/);
  const safeCalls = (pathTraceWGSL.match(/safeRawGeoNormal\(/g) ?? []).length;
  assert.ok(safeCalls >= 6, `expected safeRawGeoNormal used across hit/shadow/crevice/guide/trace paths (found ${safeCalls})`);
});

test('3D Voronoi leather_grain with crevice specOcc/coat attenuation (#6125) and RT multi-layer AR thin-film chroma (#6127)', () => {
  // #6125: leather_grain uses true 3D Voronoi cellular hashing with analytic 3D dome/crevice gradient (zero triplanar seam banding),
  // attenuating dielectric specular F0 & clearcoat inside crevices and perturbing coatN across pebble crowns.
  assert.match(materialLayerWGSL, /struct Layer \{[^}]*specOcc: f32 \}/);
  assert.match(materialLayerWGSL, /fn hash3v\(p: vec3i\) -> vec3f/);
  assert.match(materialLayerWGSL, /struct Leather3d \{ h: f32, crevice: f32, grad: vec3f \}/);
  assert.match(materialLayerWGSL, /fn leather3d\(p: vec3f, s: f32, fp: f32\) -> Leather3d/);
  assert.ok(!materialLayerWGSL.includes('fn triplanarLeather('), '2D triplanarLeather must be replaced by continuous 3D Voronoi leather3d');
  assert.ok(!materialLayerWGSL.includes('fn leatherPlane('), '2D leatherPlane must be removed in favor of leather3d');
  assert.match(materialLayerWGSL, /layer\.specOcc = mix\(1\.0, mix\(0\.08, 0\.56, cav\), cavEff\);/);
  assert.match(materialLayerWGSL, /layer\.coat \*= mix\(1\.0, mix\(0\.05, 0\.48, cav\), cavEff\);/);
  assert.match(materialLayerWGSL, /let f0 = mix\(vec3f\(0\.04\) \* layer\.specOcc, base, metallic\) \* tint;/);
  assert.match(pathTraceWGSL, /let gGuideRgb = select\(gRawBase \* gLayer\.albedoScale \* mix\(0\.45, 1\.0, gLayer\.specOcc\), gEm, gIsEm\);/);
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);

  // #6127: WebGPU RT glassReflectance & fsLitRefract preserve thinFilmAiry chromatic interference for film=0.45..0.74
  // while keeping uncoated glass (film=0) and low-film watch AR (film<=0.35) restrained.
  const rtWgsl = surfaceWGSL();
  const rtRefract = surfaceWGSL(undefined, false, true);
  assert.match(rtWgsl, /let f0 = mix\(vec3f\(0\.04\) \* layer\.specOcc, base, metallic\) \* tint;/);
  assert.match(rtWgsl, /let arHue = mix\(vec3f\(0\.78, 0\.88, 1\.0\), airyNorm, smoothstep\(0\.20, 0\.42, fc\)\);/);
  assert.match(rtWgsl, /let chromaBlend = smoothstep\(0\.36, 0\.72, fc\);/);
  assert.match(rtRefract, /let arScale = mix\(0\.24, 1\.05, smoothstep\(0\.35, 0\.68, layer\.film\)\);/);
  assert.match(rtRefract, /if \(layer\.film > 0\.35\)/);
  assert.match(rtRefract, /let outRgb = bodyCol \* \(vec3f\(1\.0\) - glassRefl\) \+ \(crGlass \+ arDirect\) \* arRefl \+ object\.emissive\.rgb;/);
});

test('Horizontal +Z turned brass anisotropic GGX parity & +Z dark OLED display glass contrast (#6145)', () => {
  // #6145 Fix 1: glTF-style anisotropic GGX alphas + true anisotropic Smith G2 + directional multiscatter compensation
  // shared across materialLayerWGSL (ggxAniso/brdfLayered) and pathTraceWGSL (halfSample) with <= 8 storage bindings.
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.match(materialLayerWGSL, /fn anisoAlphas\(a: f32, k: f32\) -> vec2f/);
  assert.match(materialLayerWGSL, /fn smithAniso\(nov: f32, nol: f32, tv: f32, bv: f32, tl: f32, bl: f32, at: f32, ab: f32\) -> f32/);
  assert.match(materialLayerWGSL, /let ab2 = anisoAlphas\(a, layer\.aniso\);/);
  assert.match(materialLayerWGSL, /vis = smithAniso\(nov, nol, tv, bv, dot\(layer\.along, l\), dot\(b, l\), ab2\.x, ab2\.y\);/);
  assert.match(materialLayerWGSL, /let eGgx = ggxDirAlbedo\(nov, aEff\);/);
  assert.match(pathTraceWGSL, /let ab2 = select\(vec2f\(a, a\), anisoAlphas\(a, k\), k > 0\.0\);/);

  // #6145 Fix 2 (PT HDR): studio-warm keeps the entire +Z tabletop OLED reflection corridor (az=135, el=16.5..35)
  // and zenith (el=85) in deep negative fill, flanked by symmetric rim strips (98, 28) & (166, 30) and off-zenith fill (135, 58).
  const hdr = studioEnvironmentHdr('studio-warm', 256);
  const sampleAt = (azDeg, elDeg) => {
    const u = ((((azDeg + 180) % 360) + 360) % 360) / 360;
    const v = (90 - elDeg) / 180;
    const x = Math.min(hdr.width - 1, Math.max(0, Math.floor(u * hdr.width)));
    const y = Math.min(hdr.height - 1, Math.max(0, Math.floor(v * hdr.height)));
    return hdr.data[(y * hdr.width + x) * 4];
  };
  for (const [az, el, label] of [
    [135, 16.5, '+Z OLED low 16.5'],
    [135, 18.6, '+Z OLED hero 18.6'],
    [135, 27.0, '+Z OLED iso 27'],
    [135, 35.0, '+Z OLED high 35'],
  ]) {
    const val = sampleAt(az, el);
    assert.ok(val < 0.05, `expected dark negative fill < 0.05 for ${label} at (${az}, ${el}), got ${val}`);
  }
  assert.ok(sampleAt(135, 85) < 0.07, `expected dark negative-fill zenith < 0.07 at (135, 85), got ${sampleAt(135, 85)}`);
  assert.ok(sampleAt(98, 28) > 5.0, `expected left +Z butterfly flank strip > 5.0 at (98, 28), got ${sampleAt(98, 28)}`);
  assert.ok(sampleAt(166, 30) > 5.0, `expected right +Z butterfly flank strip > 5.0 at (166, 30), got ${sampleAt(166, 30)}`);
  assert.ok(sampleAt(135, 58) > 4.0, `expected off-zenith +Z fill strip > 4.0 at (135, 58), got ${sampleAt(135, 58)}`);

  // #6145 Fix 2 (PT & RT dark-base smoked glass Beer-Lambert + RT split off-axis kickers + chromatic liquid liftMask).
  assert.match(pathTraceWGSL, /let tintWeight = mix\(0\.12, 0\.72, darkTint\);/);
  assert.match(pathTraceWGSL, /let smoked = darkTint \* \(1\.0 - smoothstep\(0\.90, 0\.98, transmission\)\);/);
  assert.match(productStudioWGSL, /let kickLDir = normalize\(b\.fwd \* 0\.50 - b\.right \* 0\.52 \+ b\.up \* 0\.70\);/);
  assert.match(productStudioWGSL, /let kickRDir = normalize\(b\.fwd \* 0\.50 \+ b\.right \* 0\.52 \+ b\.up \* 0\.70\);/);
  const rtRefract = surfaceWGSL(undefined, false, true);
  assert.match(rtRefract, /let uncoatedScale = mix\(0\.62, 0\.14, darkTint\);/);
  assert.match(rtRefract, /let liftMask = smoothstep\(0\.03, 0\.14, baseLum\) \* smoothstep\(0\.12, 0\.35, baseSat\);/);
  assert.match(rtRefract, /let effBeer = mix\(beer, mix\(beer \* beer \* 0\.32, beer, emMask\), smoked\);/);
});

test('WebGPU RT/PT carbon_weave continuous drape, zero +-45 deg octant seam, finish_axis control & grazing Specular AA (#6178)', () => {
  // #6178 WGSL contract (shared across RT surfaceWGSL and PT pathTraceWGSL with <= 8 storage bindings).
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);
  assert.doesNotMatch(materialLayerWGSL, /an\.x >= an\.y && an\.x >= an\.z/, 'legacy boolean octant select() snap must be removed');
  assert.match(materialLayerWGSL, /fn carbonDrapeU\(a: vec3f\) -> vec3f/);
  assert.match(materialLayerWGSL, /fn triplanarCarbon\(p: vec3f, nl: vec3f, a: vec3f, s: f32, fp: f32\) -> vec4f/);
  assert.match(materialLayerWGSL, /let wDrape = tD \* tD \* tD \* \(tD \* \(tD \* 6\.0 - 15\.0\) \+ 10\.0\);/);
  assert.match(materialLayerWGSL, /let poleDamp = 1\.0 - smoothstep\(0\.0, 0\.08, 0\.08 - abs\(nF\.z \+ 0\.82\)\);/);
  assert.match(materialLayerWGSL, /layer\.coatRough = clamp\(sqrt\(layer\.coatRough \* layer\.coatRough \+ 0\.0025 \* specAA\), 0\.04, 1\.0\);/);
  const rtWgsl = surfaceWGSL();
  assert.match(rtWgsl, /let finishFp = select\(footprint, maxFp, finishKind == 4u \|\| finishKind == 8u\);/);

  // Exact numerical mirror of carbonDrapeU + parallel-transport tangent frame across 0..180 deg & +-45 deg seam.
  const dot3 = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const cross3 = (x, y) => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  const norm3 = v => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const smoothstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  const carbonDrapeU = a => {
    const refV = Math.abs(a[0]) > 0.7 ? [0, 1, 0] : Math.abs(a[2]) > 0.7 ? [1, 0, 0] : [0, 0, 1];
    const d = dot3(refV, a);
    return norm3([refV[0] - a[0] * d, refV[1] - a[1] * d, refV[2] - a[2] * d]);
  };
  const evalCarbonFrame = (nl, a) => {
    const u = carbonDrapeU(a);
    const v = cross3(a, u);
    const nF = [dot3(nl, u), dot3(nl, v), dot3(nl, a)];
    const az = Math.abs(nF[2]);
    const tD = Math.max(0, Math.min(1, (az - 0.14) / 0.28));
    const wDrape = tD * tD * tD * (tD * (tD * 6 - 15) + 10);
    const useDn = nF[2] < -0.82;
    const nz = useDn ? Math.max(-nF[2], -0.85) : Math.max(nF[2], -0.85);
    const k = 1 / (1 + nz);
    const s = useDn ? 1 : -1;
    const tUf = [1 - nF[0] * nF[0] * k, -nF[0] * nF[1] * k, s * nF[0]];
    const tVf = [-nF[0] * nF[1] * k, 1 - nF[1] * nF[1] * k, s * nF[1]];
    const tU = [u[0] * tUf[0] + v[0] * tUf[1] + a[0] * tUf[2], u[1] * tUf[0] + v[1] * tUf[1] + a[1] * tUf[2], u[2] * tUf[0] + v[2] * tUf[1] + a[2] * tUf[2]];
    const tV = [u[0] * tVf[0] + v[0] * tVf[1] + a[0] * tVf[2], u[1] * tVf[0] + v[1] * tVf[1] + a[1] * tVf[2], u[2] * tVf[0] + v[2] * tVf[1] + a[2] * tVf[2]];
    const poleDamp = 1 - smoothstep(0, 0.08, 0.08 - Math.abs(nF[2] + 0.82));
    return { u, v, nF, wDrape, tU, tV, poleDamp };
  };

  // 1. Orthonormality & C^inf continuity across +-45 deg boundary (zero octant jump) and 0..65 deg single-sheet drape.
  const zAxis = [0, 0, 1];
  for (const phiDeg of [0, 30, 45, 90, 135, 225]) {
    const phi = (phiDeg * Math.PI) / 180;
    const nBefore = [Math.sin((44.99 * Math.PI) / 180) * Math.cos(phi), Math.sin((44.99 * Math.PI) / 180) * Math.sin(phi), Math.cos((44.99 * Math.PI) / 180)];
    const nAfter = [Math.sin((45.01 * Math.PI) / 180) * Math.cos(phi), Math.sin((45.01 * Math.PI) / 180) * Math.sin(phi), Math.cos((45.01 * Math.PI) / 180)];
    const f0 = evalCarbonFrame(nBefore, zAxis);
    const f1 = evalCarbonFrame(nAfter, zAxis);
    assert.equal(f0.wDrape, 1, `single drape sheet at 44.99 deg (phi=${phiDeg})`);
    assert.equal(f1.wDrape, 1, `single drape sheet at 45.01 deg (phi=${phiDeg})`);
    assert.ok(Math.abs(dot3(f0.tU, nBefore)) < 1e-12 && Math.abs(dot3(f0.tV, nBefore)) < 1e-12);
    assert.ok(Math.abs(dot3(f0.tU, f0.tV)) < 1e-12);
    assert.ok(Math.abs(Math.hypot(...f0.tU) - 1) < 1e-12 && Math.abs(Math.hypot(...f0.tV) - 1) < 1e-12);
    const angleJumpU = Math.acos(Math.min(1, Math.abs(dot3(f0.tU, f1.tU))));
    const angleJumpV = Math.acos(Math.min(1, Math.abs(dot3(f0.tV, f1.tV))));
    assert.ok(angleJumpU < 5e-4 && angleJumpV < 5e-4, `smooth tangent across 45 deg (phi=${phiDeg}): dU=${angleJumpU}, dV=${angleJumpV}`);
  }

  // 2. Antipodal south-pole transition damps anisotropy cleanly to 0 right at the switch latitude nF.z = -0.82 (zero NaN/seam).
  const nAntipodeSwitch = [Math.sqrt(1 - 0.82 * 0.82), 0, -0.82];
  const fSwitch = evalCarbonFrame(nAntipodeSwitch, zAxis);
  assert.equal(fSwitch.poleDamp, 0, 'poleDamp vanishes at exact antipode switch latitude');
  const fBottom = evalCarbonFrame([0, 0, -1], zAxis);
  assert.equal(fBottom.poleDamp, 1, 'bottom flat cap retains full crisp anisotropy');
  assert.ok(Math.abs(dot3(fBottom.tU, [1, 0, 0])) > 0.999999);

  // 3. finish_axis=x vs y vs z vs arbitrary tilted vector produce distinct orthonormal drape frames & 90-deg rotated top weave.
  const fZ = evalCarbonFrame([0, 0, 1], [0, 0, 1]);
  const fX = evalCarbonFrame([0, 0, 1], [1, 0, 0]);
  const fY = evalCarbonFrame([0, 0, 1], [0, 1, 0]);
  const fDiag = evalCarbonFrame([0, 0, 1], norm3([1, 1, 1]));
  assert.ok(Math.abs(dot3(fZ.tU, [1, 0, 0])) > 0.999999 && Math.abs(dot3(fZ.tV, [0, 1, 0])) > 0.999999);
  assert.ok(Math.abs(dot3(fX.tU, [0, 1, 0])) > 0.999999, 'finish_axis=x rotates top warp tangent by 90 deg from finish_axis=z');
  assert.ok(Math.abs(dot3(fY.tU, [0, 1, 0])) > 0.999999 && Math.abs(dot3(fY.tV, [1, 0, 0])) > 0.999999);
  assert.ok(Math.abs(dot3(fDiag.tU, [0, 0, 1])) < 1e-12 && Math.abs(Math.hypot(...fDiag.tU) - 1) < 1e-12);
});

test('WebGPU RT/PT dark leather_grain Toksvig specular AA & wire_mesh open-back aperture cutout (#6214)', () => {
  // 1. Storage binding budget preserved (<= 8 var<storage, in pathTraceWGSL)
  const storageBindings = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(storageBindings <= 8, `WebGPU limit requires <= 8 var<storage, bindings, got ${storageBindings}`);

  // 2. leather_grain (kind == 11u): soft-clamped gradient, footprint nFade, attenuated coatN blend (not raw 0.72),
  //    Toksvig footprint roughness broadening on both base & clearcoat, plus RT maxFp & dpdx/dpdy screen-space AA.
  assert.match(materialLayerWGSL, /let gt = gtRaw \* \(1\.45 \/ max\(gtLen \+ 0\.55, 1\.45\)\);/);
  assert.match(materialLayerWGSL, /let nFade = 1\.0 - smoothstep\(0\.16, 0\.58, fp\);/);
  assert.match(materialLayerWGSL, /let coatBlend = 0\.32 \* nFade;/);
  assert.doesNotMatch(materialLayerWGSL, /mix\(n, layer\.n, 0\.72\)/, 'unfiltered 0.72 coatN blend must be replaced by attenuated coatBlend');
  assert.match(materialLayerWGSL, /let toksvigVar = \(0\.16 \* smoothstep\(0\.08, 0\.56, fp\) \+ 0\.14 \* min\(slope2, 1\.2\) \* smoothstep\(0\.04, 0\.42, fp\)\) \* k;/);
  assert.match(materialLayerWGSL, /layer\.coatRough = clamp\(sqrt\(layer\.coatRough \* layer\.coatRough \+ toksvigVar \* 0\.75\), 0\.04, 1\.0\);/);

  const rtWgsl = surfaceWGSL();
  assert.match(rtWgsl, /let layerFp = select\(finishFp, maxFp, finishKind == 11u\);/);
  assert.match(rtWgsl, /let dnx = dpdx\(layer\.n\);/);
  assert.match(rtWgsl, /let dcnx = dpdx\(layer\.coatN\);/);

  // 3. wire_mesh (kind == 14u) open-back aperture cutout across RT surface, RT shadow depth, and PT hit/shadow paths,
  //    strictly gated on kind == 14u AND alphaCutoff > 0 (zero side effects on opaque wire_mesh or other finishes).
  assert.match(materialLayerWGSL, /fn wireMeshHalfWidth\(openArea: f32\) -> f32/);
  assert.match(materialLayerWGSL, /fn triplanarWireMeshOpen\(p: vec3f, nl: vec3f, s: f32, fp: f32, openArea: f32\) -> vec2f/);
  assert.match(rtWgsl, /if \(finishKind == 14u && object\.pick\.w > 0u\)/);
  assert.match(rtWgsl, /if \(wmOpen\.y < 0\.5\) \{ discard; \}/);
  assert.match(pickWGSL, /fn wireMeshDepthCutout\(world: vec3f, geoN: vec3f\) -> bool/);
  assert.match(pickWGSL, /if \(clippedAway\(in\.world\) \|\| wireCut\) \{ discard; \}/);
  assert.match(pathTraceWGSL, /fn wireMeshApertureHit\(world: vec3f, rawGn: vec3f\) -> bool/);
  assert.match(pathTraceWGSL, /wireMeshApertureHit\(world, rawGeoN\)/);

  // 4. Quantitative wireMeshHalfWidth open-area calibration: (1 - 2 * hw)^2 == openArea across [0.15, 0.80]
  const wireMeshHalfWidth = (openArea) => Math.min(0.25, Math.max(0.08, (1 - Math.sqrt(Math.min(0.85, Math.max(0.10, openArea)))) * 0.5));
  for (const openArea of [0.25, 0.36, 0.45, 0.55, 0.70]) {
    const hw = wireMeshHalfWidth(openArea);
    const achievedOpen = (1 - 2 * hw) ** 2;
    assert.ok(Math.abs(achievedOpen - openArea) < 1e-6, `openArea=${openArea}: achieved=${achievedOpen}, hw=${hw}`);
  }

  // 5. Packing alphaCutoff for wire_mesh in scene.ts & traceScene preserves exact open_area value (0 keeps opaque fallback)
  const g = new Geometry(prepareGeometry({
    positions: new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }), owner);
  const mOpen = new Mesh(g, owner, 1, { material: { color: '#8c9096', metallic: 0.86, roughness: 0.26, finish: { kind: 'wire_mesh', scale: 2.0, strength: 0.95 }, alphaCutoff: 0.48 } });
  const mOpaque = new Mesh(g, owner, 2, { material: { color: '#8c9096', metallic: 0.86, roughness: 0.26, finish: { kind: 'wire_mesh', scale: 2.0, strength: 0.95 } } });
  assert.equal(mOpen.transparent, false, 'alpha-cutout wire_mesh stays in opaque depth-buffered pass (glTF MASK)');
  const buf = new Float32Array(OBJECT_BYTES / 4);
  mOpen.pack(buf, 0, 1);
  const uOpen = new Uint32Array(buf.buffer);
  assert.equal(uOpen[43], 480, 'RT object.pick.w packs alphaCutoff * 1000');
  mOpaque.pack(buf, 0, 1);
  assert.equal(new Uint32Array(buf.buffer)[43], 0, 'opaque wire_mesh keeps object.pick.w == 0');
  const ts = traceScene([mOpen, mOpaque]);
  assert.ok(Math.abs(ts.materials[38] - 0.48) < 1e-6, `PT material[0] tex.z == 0.48, got ${ts.materials[38]}`);
  assert.equal(ts.materials[52 + 38], 0, 'PT opaque material[1] tex.z == 0');
});

test('WebGPU PT planar tilted-glass anti-glare scrim & RT nested double-transmission liquid fidelity', () => {
  // 1. Storage binding ceiling (WebGPU <= 8) preserved on both PT and RT refraction shaders
  const ptStorage = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(ptStorage <= 8, `PT storage bindings must stay <= 8, got ${ptStorage}`);

  // 2. PT planar glass anti-glare compression applies strictly to HDR studio-warm (params.env.x < -0.5),
  //    smooth uncoated planar faces (isFlatGlass, film <= 0.01, rough < 0.08), and both front reflection split
  //    and back-face internal reflection exit (flatGlassKnee && prevWasDelta), while keeping curved vessels
  //    and white-furnace uniform environments untouched.
  assert.match(pathTraceWGSL, /var flatGlassKnee = 0\.0;/);
  assert.match(pathTraceWGSL, /isFlatGlass = dot\(n0u, n1u\) > 0\.9999 && dot\(n1u, n2u\) > 0\.9999;/);
  assert.match(pathTraceWGSL, /if \(params\.env\.x < -0\.5 && isFlatGlass\)/);
  assert.match(pathTraceWGSL, /if \(params\.env\.x < -0\.5 && flatGlassKnee > 0\.0 && prevWasDelta\)/);
  assert.match(pathTraceWGSL, /let baseClamped = clamp\(base, vec3f\(0\.002\), vec3f\(0\.999\)\);/);

  // 3. RT fsLitRefract decodes nesting roles (isEnclosed / isOuterShell), applies glass-liquid interface IOR
  //    along enclosed sidewalls while preserving meniscus air Fresnel, uses smooth ray-ellipsoid chords
  //    (ellipExit) to eliminate AABB corner creases, guards outer glass shells from bleeding uncovered studio
  //    background over inner liquids (screenSample), preserves dark chromatic Beer-Lambert floor (0.002),
  //    and compresses standalone dark-backing display glare in studio-warm.
  const rtRefract = surfaceWGSL(undefined, false, true);
  assert.match(rtRefract, /let nestRole = u32\(max\(refractParams\.boundsMax\.w, 0\.0\) \+ 0\.5\);/);
  assert.match(rtRefract, /let isEnclosed = \(nestRole & 1u\) != 0u;/);
  assert.match(rtRefract, /let isOuterShell = \(nestRole & 2u\) != 0u;/);
  assert.match(rtRefract, /let ifaceIor = select\(ior, mix\(1\.0 \+ abs\(ior - 1\.47\) \* 0\.55, ior, meniscusAir\), isEnclosed\);/);
  assert.match(rtRefract, /let ellipExit = max\(0\.0, \(-eqb \+ sqrt\(max\(eqb \* eqb - eqa \* eqc, 0\.0\)\)\) \/ eqa\);/);
  assert.match(rtRefract, /if \(\(isOuterShell \|\| refractParams\.optics\.w > 0\.5\) && screenSample\.a > 0\.5 && bgSample\.a < 0\.5\)/);
  assert.match(rtRefract, /let sigmaA = -log\(clamp\(base, vec3f\(0\.002\), vec3f\(0\.999\)\)\);/);
  assert.match(rtRefract, /let darkBacking = select\(0\.0, 1\.0 - smoothstep\(0\.015, 0\.10, bgBackLum\), !isOuterShell && bgSample\.a > 0\.5\);/);

  // 4. Quantitative Beer-Lambert dark-coffee chromaticity check: floor 0.002 preserves warm #1C1008 R>G>B ratio
  //    whereas legacy 0.01 collapsed G & B identically to neutral grey.
  const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const coffeeLin = [28, 16, 8].map((u) => srgbToLin(u / 255));
  const beer002 = coffeeLin.map((c) => Math.exp(Math.log(Math.max(0.002, c)) * (20 / 36)));
  assert.ok(beer002[0] > beer002[1] * 1.25 && beer002[1] > beer002[2] * 1.2,
    `expected warm espresso R>G>B Beer-Lambert decay at 0.002 floor, got ${beer002.map((v) => v.toFixed(4))}`);
});

test('dual studio glass transmission backdrop lobe and 3D concentric cathedral wood_grain albedo veins', async (t) => {
  // 1. Storage binding ceiling (WebGPU <= 8) preserved on pathTraceWGSL.
  const ptStorage = (pathTraceWGSL.match(/var<storage,/g) ?? []).length;
  assert.ok(ptStorage <= 8, `PT storage bindings must stay <= 8, got ${ptStorage}`);

  // 2. Dual studio backdrop uniform packing in PathTraceSession:
  //    - studio-warm HDR + light #F4F3EF backdrop packs warm AgX-calibrated radiance & brightGate == 1.
  //    - studio-warm HDR + dark #111318 backdrop keeps backdrop.w == 0 (no false white glass glow).
  //    - Non-HDR (white furnace / standard studio) keeps backdrop == [0, 0, 0, 0].
  const createdBuffers = [];
  const fakeDevice = {
    limits: { maxTextureDimension2D: 2048, maxTextureArrayLayers: 16, maxBufferSize: 1e8, maxStorageBufferBindingSize: 1e8 },
    pushErrorScope() {},
    async popErrorScope() { return null; },
    createShaderModule() { return { async getCompilationInfo() { return { messages: [] }; } }; },
    async createComputePipelineAsync() { return { getBindGroupLayout() { return {}; } }; },
    createBuffer(desc) {
      const b = { ...desc, data: new ArrayBuffer(desc.size), destroy() {} };
      createdBuffers.push(b);
      return b;
    },
    createTexture() { return { createView() { return {}; }, destroy() {} }; },
    createBindGroup() { return {}; },
    queue: {
      writeBuffer(buf, offset, data) {
        const src = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        new Uint8Array(buf.data).set(src, offset);
      },
      writeTexture() {},
      submit() {},
    },
  };
  const baseSnap = {
    meshes: [mesh()],
    camera: new Camera({ projection: 'perspective', position: [0, -100, 40], target: [0, 0, 0], up: [0, 0, 1], fovY: 35 }),
    environment: { renderStyle: 'studio-warm', toneMapping: 'agx', exposure: 0.78 },
    lights: [],
    background: { top: [0.957, 0.953, 0.937], bottom: [0.957, 0.953, 0.937] },
    width: 4,
    height: 4,
    clipped: false,
  };
  const hdrMini = studioEnvironmentHdr('studio-warm', 32);

  createdBuffers.length = 0;
  const sLight = await PathTraceSession.create(fakeDevice, baseSnap, { hdrEnvironment: hdrMini }, () => {});
  t.after(() => sLight.dispose());
  const pfLight = new Float32Array(createdBuffers.find((b) => b.label === 'trace camera').data);
  assert.equal(pfLight.length, 96);
  assert.equal(pfLight[95], 1, 'light #F4F3EF studio-warm backdrop must enable brightGate=1');
  assert.ok(pfLight[92] > 2.5 && pfLight[92] >= pfLight[93] && pfLight[93] > pfLight[94],
    `expected warm-neutral AgX-calibrated backdrop radiance R>=G>B > 2.5, got [${pfLight[92].toFixed(2)}, ${pfLight[93].toFixed(2)}, ${pfLight[94].toFixed(2)}]`);

  createdBuffers.length = 0;
  const sDark = await PathTraceSession.create(
    fakeDevice,
    { ...baseSnap, background: { top: [0.067, 0.075, 0.094], bottom: [0.067, 0.075, 0.094] } },
    { hdrEnvironment: hdrMini },
    () => {},
  );
  t.after(() => sDark.dispose());
  const pfDark = new Float32Array(createdBuffers.find((b) => b.label === 'trace camera').data);
  assert.equal(pfDark[95], 0, 'dark backdrop must keep transmission backdrop lobe disabled (w=0)');

  createdBuffers.length = 0;
  const sNonHdr = await PathTraceSession.create(fakeDevice, baseSnap, {}, () => {});
  t.after(() => sNonHdr.dispose());
  const pfNonHdr = new Float32Array(createdBuffers.find((b) => b.label === 'trace camera').data);
  assert.deepEqual([...pfNonHdr.slice(92, 96)], [0, 0, 0, 0], 'non-HDR (e.g. white furnace) leaves backdrop uniform zeroed');

  // 3. Path-trace WGSL contract: dual backdrop lobe strictly applies to HDR studio-warm forward refracted
  //    escape (hadGlassRefract && !hadGlassRefl && bounce == 0u), preserving flatGlassKnee, TIR rims, and opaque metals.
  assert.match(pathTraceWGSL, /backdrop: vec4f,/);
  assert.match(pathTraceWGSL, /let primaryDir = d;/);
  assert.match(pathTraceWGSL, /var hadGlassRefract = false;/);
  assert.match(pathTraceWGSL, /var hadGlassRefl = false;/);
  assert.match(pathTraceWGSL, /else if \(params\.env\.x < -0\.5 && params\.backdrop\.w > 0\.0 && hadGlassRefract && !hadGlassRefl && bounce == 0u\)/);
  assert.match(pathTraceWGSL, /let forwardAlign = dot\(d, primaryDir\);/);
  assert.match(pathTraceWGSL, /let backdropW = smoothstep\(0\.22, 0\.78, forwardAlign\) \* params\.backdrop\.w;/);
  assert.match(pathTraceWGSL, /missEnv = mix\(missEnv, max\(missEnv, studioBg\), backdropW\);/);

  // 4. 3D concentric cathedral wood_grain contract across shared materialLayerWGSL (both RT surfaceWGSL and PT pathTraceWGSL):
  assert.match(materialLayerWGSL, /let c = q \* 0\.135;/);
  assert.match(materialLayerWGSL, /let uBow = 1\.15 \* sin\(c\.z \* 0\.22 \+ 0\.65\) \+ 0\.18 \* c\.z;/);
  assert.match(materialLayerWGSL, /let ringBand = band\(0\.18, fp\);/);
  assert.match(materialLayerWGSL, /let fade = select\(select\(select\(band\(1\.0, fp\), band\(0\.45, fp\), kind == 11u\), band\(0\.18, fp\), kind == 15u\), 1\.0 - smoothstep\(0\.18, 0\.44, fp\), kind == 4u\);/);
  assert.match(materialLayerWGSL, /let veinDepth = mix\(0\.72, 1\.14, wd\.x\);/);
  assert.match(materialLayerWGSL, /layer\.specOcc = mix\(1\.0, 1\.0 - wd\.y \* 0\.48, fade \* k\);/);
  const rtWgsl = surfaceWGSL();
  assert.match(rtWgsl, /let uBow = 1\.15 \* sin\(c\.z \* 0\.22 \+ 0\.65\) \+ 0\.18 \* c\.z;/);
  assert.match(rtWgsl, /layer\.specOcc = mix\(1\.0, 1\.0 - wd\.y \* 0\.48, fade \* k\);/);

  // 5. Numerical verification of 3D cathedral growth-ring dynamic range & finish_scale monotonicity:
  //    On a 160x116 mm walnut top deck at typical hero footprint (0.65 mm), albedoScale spans strong
  //    heartwood (< 0.62) to springwood (> 1.12) contrast, and ring count scales inversely with finish_scale.
  const smoothstep = (e0, e1, x) => { const u = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return u * u * (3 - 2 * u); };
  const bandCpu = (f, fp) => 1 - smoothstep(0.3, 0.8, fp * f);
  const evalRingContrast = (scale, footprint) => {
    const fp = (footprint * 0.42) / scale;
    const fade = bandCpu(0.18, fp);
    const ringBand = bandCpu(0.18, fp);
    let minAlb = Infinity, maxAlb = -Infinity, transitions = 0, prevAbove = null;
    for (let yi = -50; yi <= 50; yi += 1) {
      const qx = 9 / scale, qy = yi / scale, qz = 0;
      const cx = qx * 0.135, cy = qy * 0.135, cz = qz * 0.135;
      const uBow = 1.15 * Math.sin(cz * 0.22 + 0.65) + 0.18 * cz;
      const vBow = 0.45 * Math.cos(cz * 0.17 - 0.40);
      const radial = Math.hypot(cx + uBow + 2.35, cy + vBow - 1.15) + 0.95;
      const ph = radial - Math.floor(radial);
      const lateBand = Math.pow(smoothstep(0.0, 0.28, ph) * (1 - smoothstep(0.68, 0.97, ph)), 1.35);
      const rawRing = Math.min(1, Math.max(0, lateBand * 0.93));
      const wdX = 0.5 * (1 - ringBand) + smoothstep(0.04, 0.92, rawRing) * ringBand;
      const woodAlb = (0.54 + (1.18 - 0.54) * wdX) * (0.72 + (1.14 - 0.72) * wdX);
      const albScale = 1 + (woodAlb - 1) * fade * 0.75;
      if (albScale < minAlb) minAlb = albScale;
      if (albScale > maxAlb) maxAlb = albScale;
      const above = wdX > 0.5;
      if (prevAbove !== null && above !== prevAbove) transitions++;
      prevAbove = above;
    }
    return { minAlb, maxAlb, transitions };
  };
  const defWood = evalRingContrast(0.8, 0.65);
  assert.ok(defWood.minAlb <= 0.62 && defWood.maxAlb >= 1.12,
    `expected strong heartwood..springwood albedo range at default s=0.8, got [${defWood.minAlb.toFixed(3)}, ${defWood.maxAlb.toFixed(3)}]`);
  const wideWood = evalRingContrast(1.5, 0.65);
  const fineWood = evalRingContrast(0.4, 0.65);
  assert.ok(wideWood.transitions > 4 && fineWood.transitions > wideWood.transitions * 2,
    `expected finish_scale monotonicity (wide transitions=${wideWood.transitions} < fine transitions=${fineWood.transitions})`);
  const farWood = evalRingContrast(0.8, 12.0);
  assert.ok(Math.abs(farWood.maxAlb - farWood.minAlb) < 0.05,
    `expected wood_grain to filter cleanly at extreme zoom-out, got span ${(farWood.maxAlb - farWood.minAlb).toFixed(4)}`);
});

test('Surface finish brushDir and mapping bit-packing & WGSL wiring (#6309)', () => {
  // packSurfaceFinishCode packs kind in bits 0..4, brushDir='v' in bit 5 (32), mapping in bits 6..7 (64/128).
  assert.equal(packSurfaceFinishCode(null), 0);
  assert.equal(packSurfaceFinishCode({ kind: 'brushed_metal' }), 9);
  assert.equal(packSurfaceFinishCode({ kind: 'brushed_metal', brushDir: 'u' }), 9);
  assert.equal(packSurfaceFinishCode({ kind: 'brushed_metal', brushDir: 'v' }), 9 | 32);
  assert.equal(packSurfaceFinishCode({ kind: 'wood_grain' }), 15);
  assert.equal(packSurfaceFinishCode({ kind: 'wood_grain', mapping: 'radial' }), 15);
  assert.equal(packSurfaceFinishCode({ kind: 'wood_grain', mapping: 'triplanar' }), 15 | 64);
  assert.equal(packSurfaceFinishCode({ kind: 'wood_grain', mapping: 'axis' }), 15 | 128);
  assert.equal(packSurfaceFinishCode({ kind: 'wire_mesh', brushDir: 'v', mapping: 'triplanar' }), 14 | 32 | 64);

  // traceScene writes packed code into TraceMaterial.finish.x without changing stride.
  const mU = mesh({ material: { color: '#cccccc', finish: { kind: 'brushed_metal', brushDir: 'u' } } });
  const mV = mesh({ material: { color: '#cccccc', finish: { kind: 'brushed_metal', brushDir: 'v' } } });
  const mTri = mesh({ material: { color: '#6b3e26', finish: { kind: 'wood_grain', mapping: 'triplanar' } } });
  const ts = traceScene([mU, mV, mTri]);
  assert.equal(ts.materials[24], 9);
  assert.equal(ts.materials[52 + 24], 9 | 32);
  assert.equal(ts.materials[52 * 2 + 24], 15 | 64);

  // materialOf preserves valid brushDir/mapping and strips invalid ones.
  assert.equal(materialOf({ finish: { kind: 'brushed_metal', brushDir: 'v' } }).finish?.brushDir, 'v');
  assert.equal(materialOf({ finish: { kind: 'wood_grain', mapping: 'triplanar' } }).finish?.mapping, 'triplanar');
  assert.equal(materialOf({ finish: { kind: 'wood_grain', mapping: 'axis' } }).finish?.mapping, 'axis');
  assert.equal(materialOf({ finish: { kind: 'wood_grain', mapping: 'invalid' } }).finish?.mapping, undefined);

  // All shader consumers mask finish.x with & 31u and unpack brushV / mappingMode.
  assert.match(materialLayerWGSL, /let kind = finishCode & 31u;/);
  assert.match(materialLayerWGSL, /let brushV = \(finishCode & 32u\) != 0u;/);
  assert.match(materialLayerWGSL, /let mappingMode = \(finishCode >> 6u\) & 3u;/);
  assert.match(materialLayerWGSL, /fn triplanarBrushedDir\(/);
  assert.match(materialLayerWGSL, /fn woodGrainTriplanar\(/);
  assert.match(materialLayerWGSL, /fn woodGrainAxis\(/);
  assert.match(materialLayerWGSL, /fn woodGrainEvalMapped\(/);
  assert.match(pathTraceWGSL, /\(u32\(object\.finish\.x \+ 0\.5\) & 31u\) != 14u/);
  assert.match(pathTraceWGSL, /\(u32\(m\.finish\.x \+ 0\.5\) & 31u\) == 14u/);
  assert.match(pickWGSL, /\(u32\(object\.finish\.x \+ 0\.5\) & 31u\) == 14u/);
  assert.match(surfaceWGSL(), /let finishKind = u32\(object\.finish\.x \+ 0\.5\) & 31u;/);
});
