import test from 'node:test';
import assert from 'node:assert/strict';
import { traceScene, traceSize } from '../dist/viewer/path-trace-scene.js';
import {
  balanceHeuristicMis,
  buildEnvImportanceCdf,
  evalEnvImportancePdf,
  packEnvCdfBuffer,
  sampleEnvImportanceCdf,
} from '../dist/viewer/path-trace-env.js';
import { pathTraceBlitWGSL, pathTraceWGSL } from '../dist/viewer/shaders/path-trace.js';
import { Geometry, Mesh } from '../dist/viewer/scene.js';
import { prepareGeometry } from '../dist/viewer/geometry.js';
import { translation } from '../dist/viewer/math.js';
import { packedRayHit } from '../dist/compute/bvhPack.js';
const owner = { requestRender() {}, sceneMoved() {} };
const mesh = options => new Mesh(new Geometry(prepareGeometry({ positions: [0, 0, 0, 2, 0, 0, 0, 2, 0], uvs: [0, 0, 1, 0, 0, 1] }), owner), owner, 1, options ?? {});
test('path trace packed source ids, material and instance attributes survive world transforms', () => {
  const m = mesh({ material: { color: '#ff0000', metallic: 0.75, roughness: 0.2, finish: { kind: 'brushed', scale: 2 }, clearcoat: 0.4, film: 0.5 }, transform: translation([3, 4, 0]), instances: { transforms: [...translation([0, 0, 5]), ...translation([10, 0, 0])], colors: [1, 0.5, 1, 0.25, 1, 1] } });
  const p = traceScene([m]);
  assert.equal(p.bvh.triangleCount, 2); assert.equal(p.attributes.length, 64); assert.equal(p.materials.length, 48);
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
test('path trace packs dielectric transmission and ior into TraceMaterial without altering stride', () => {
  const glass = mesh({ material: { color: '#d8f0ff', roughness: 0.08, transmission: 0.92, ior: 1.58 } });
  const fallback = mesh({ material: { color: '#ffffff' } });
  const p = traceScene([glass, fallback]);
  assert.equal(p.materials.length, 96);
  assert.ok(Math.abs(p.materials[46] - 0.92) < 1e-6);
  assert.ok(Math.abs(p.materials[47] - 1.58) < 1e-6);
  assert.equal(p.materials[48 + 46], 0);
  assert.equal(p.materials[48 + 47], 1.5);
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
  assert.ok(pathTraceWGSL.includes('exp(-sigmaA * h.t)'));
  assert.ok(pathTraceBlitWGSL.includes('textureSample(srcTex, srcSampler, in.uv)'));
});
