import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from '../dist/viewer/camera.js';
import { packFrame } from '../dist/viewer/lights.js';
import { FRAME_BYTES, MAX_SHADOWS, MAX_CLIP_PLANES, surfaceWGSL } from '../dist/viewer/shaders.js';
import { DEFAULT_SURFACE_ANALYSIS, surfaceAnalysisOf } from '../dist/viewer/viewer-types.js';
import { Viewer, ViewerError } from '../dist/viewer/viewer.js';

const SHADOW_ACTIVE_U32_OFFSET = 252 + 4 * MAX_CLIP_PLANES + MAX_SHADOWS * 20;

test('surfaceAnalysisOf validates inputs, applies defaults, and clamps numeric ranges', () => {
  assert.deepEqual(surfaceAnalysisOf(undefined), DEFAULT_SURFACE_ANALYSIS);
  assert.deepEqual(surfaceAnalysisOf(null), DEFAULT_SURFACE_ANALYSIS);
  assert.deepEqual(surfaceAnalysisOf({}), DEFAULT_SURFACE_ANALYSIS);

  assert.deepEqual(surfaceAnalysisOf({ mode: 'zebra' }), {
    mode: 'zebra',
    stripeCount: 16,
    axis: 'horizontal',
    contrast: 0.92,
  });
  assert.deepEqual(surfaceAnalysisOf({ mode: 'zebra', stripeCount: 500, axis: 'vertical', contrast: 2.5 }), {
    mode: 'zebra',
    stripeCount: 128,
    axis: 'vertical',
    contrast: 1,
  });
  assert.deepEqual(surfaceAnalysisOf({ mode: 'zebra', stripeCount: 0.5, axis: 'diagonal', contrast: -1 }), {
    mode: 'zebra',
    stripeCount: 1,
    axis: 'diagonal',
    contrast: 0,
  });

  assert.throws(() => surfaceAnalysisOf({ mode: 'curv' }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'zebra', axis: 'z' }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'zebra', stripeCount: 0 }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'zebra', stripeCount: Number.NaN }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'zebra', contrast: Number.POSITIVE_INFINITY }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
});

test('packFrame preserves exact FRAME_BYTES and zero-overhead default layout when surfaceAnalysis is off', () => {
  assert.equal(FRAME_BYTES, 2368);
  const cam = new Camera({ position: [4, -6, 4], target: [0, 0, 0], up: [0, 0, 1] });
  const vp = cam.viewProjection(1.5);
  const baseline = packFrame(vp, cam, [{ kind: 'directional', direction: [-0.4, 0.6, -1] }], {});
  const explicitNone = packFrame(vp, cam, [{ kind: 'directional', direction: [-0.4, 0.6, -1] }], {}, null, [1, 1, 1, 0], null, null, null, undefined, DEFAULT_SURFACE_ANALYSIS);

  assert.equal(baseline.byteLength, FRAME_BYTES);
  assert.deepEqual(baseline, explicitNone);
  const baseU32 = new Uint32Array(baseline.buffer);
  assert.equal(baseU32[SHADOW_ACTIVE_U32_OFFSET + 2], 0);
  assert.equal(baseU32[SHADOW_ACTIVE_U32_OFFSET + 3], 0);

  for (const [axis, expectedAxisCode] of [['horizontal', 0], ['vertical', 1], ['diagonal', 2]]) {
    const analysis = surfaceAnalysisOf({ mode: 'zebra', stripeCount: 24, axis, contrast: 0.75 });
    const zebra = packFrame(vp, cam, [{ kind: 'directional', direction: [-0.4, 0.6, -1] }], {}, null, [1, 1, 1, 0], null, null, null, undefined, analysis);
    const u32 = new Uint32Array(zebra.buffer);
    assert.equal(u32[SHADOW_ACTIVE_U32_OFFSET + 2], 1 | (expectedAxisCode << 8));
    const packed = u32[SHADOW_ACTIVE_U32_OFFSET + 3];
    assert.equal(packed & 0xffff, 24 * 256);
    assert.equal((packed >>> 16) & 0xffff, Math.round(0.75 * 65535));
    // Every word outside shadowActive.zw remains identical to PBR baseline.
    for (let i = 0; i < baseU32.length; i++) {
      if (i === SHADOW_ACTIVE_U32_OFFSET + 2 || i === SHADOW_ACTIVE_U32_OFFSET + 3) continue;
      assert.equal(u32[i], baseU32[i], `unexpected mutation at u32[${i}]`);
    }
  }
});

test('surfaceWGSL integrates zebraShade in uniform control flow before discard for standard, custom, and capSamples shaders', () => {
  for (const code of [
    surfaceWGSL(),
    surfaceWGSL({ expression: 'vec3f(0.2, 0.4, 0.8)' }),
    surfaceWGSL(undefined, true),
  ]) {
    assert.match(code, /fn zebraIntegral\(x: f32\) -> f32/);
    assert.match(code, /fn zebraShade\(world: vec3f, n: vec3f\) -> vec3f/);
    const litStart = code.indexOf('fn litColor(');
    const zebraBranch = code.indexOf('if ((frame.shadowActive.z & 0xffu) == 1u)', litStart);
    const zebraCall = code.indexOf('zebraShade(in.world, n)', zebraBranch);
    const firstDiscardInLit = code.indexOf('discard;', litStart);
    assert.ok(litStart > 0 && zebraBranch > litStart && zebraCall > zebraBranch);
    assert.ok(zebraCall < firstDiscardInLit, 'zebraShade (which calls fwidth) must execute before any discard in litColor');
  }
});

test('Viewer.surfaceAnalysis getter/setter validates and schedules renders only on state changes', () => {
  const viewer = Object.create(Viewer.prototype);
  let renders = 0;
  Object.assign(viewer, {
    _surfaceAnalysis: DEFAULT_SURFACE_ANALYSIS,
    requestRender() { renders++; },
  });

  assert.deepEqual(viewer.surfaceAnalysis, DEFAULT_SURFACE_ANALYSIS);
  viewer.surfaceAnalysis = { mode: 'none' };
  assert.equal(renders, 0, 'no-op update does not trigger render');

  viewer.surfaceAnalysis = { mode: 'zebra', stripeCount: 20, axis: 'vertical', contrast: 0.95 };
  assert.equal(renders, 1);
  assert.deepEqual(viewer.surfaceAnalysis, { mode: 'zebra', stripeCount: 20, axis: 'vertical', contrast: 0.95 });

  viewer.surfaceAnalysis = { mode: 'zebra', stripeCount: 20, axis: 'vertical', contrast: 0.95 };
  assert.equal(renders, 1, 'identical zebra update does not trigger redundant render');

  viewer.surfaceAnalysis = null;
  assert.equal(renders, 2);
  assert.deepEqual(viewer.surfaceAnalysis, DEFAULT_SURFACE_ANALYSIS);
});
