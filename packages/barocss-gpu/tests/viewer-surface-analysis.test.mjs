import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from '../dist/viewer/camera.js';
import { packFrame } from '../dist/viewer/lights.js';
import { FRAME_BYTES, MAX_SHADOWS, MAX_CLIP_PLANES, surfaceWGSL } from '../dist/viewer/shaders.js';
import { DEFAULT_SURFACE_ANALYSIS, surfaceAnalysisOf } from '../dist/viewer/viewer-types.js';
import { Viewer, ViewerError } from '../dist/viewer/viewer.js';

const SHADOW_ACTIVE_U32_OFFSET = 252 + 4 * MAX_CLIP_PLANES + MAX_SHADOWS * 20;

test('surfaceAnalysisOf validates inputs, applies defaults, and clamps numeric ranges for zebra, draft, and curvature', () => {
  assert.deepEqual(surfaceAnalysisOf(undefined), DEFAULT_SURFACE_ANALYSIS);
  assert.deepEqual(surfaceAnalysisOf(null), DEFAULT_SURFACE_ANALYSIS);
  assert.deepEqual(surfaceAnalysisOf({}), DEFAULT_SURFACE_ANALYSIS);

  assert.deepEqual(surfaceAnalysisOf({ mode: 'zebra' }), {
    mode: 'zebra',
    stripeCount: 16,
    axis: 'horizontal',
    contrast: 0.92,
    pullAxis: 'z',
    draftAngle: 3,
    curvatureScale: 0.5,
    curvatureMetric: 'mean',
  });
  assert.deepEqual(surfaceAnalysisOf({ mode: 'zebra', stripeCount: 500, axis: 'vertical', contrast: 2.5 }), {
    mode: 'zebra',
    stripeCount: 128,
    axis: 'vertical',
    contrast: 1,
    pullAxis: 'z',
    draftAngle: 3,
    curvatureScale: 0.5,
    curvatureMetric: 'mean',
  });
  assert.deepEqual(surfaceAnalysisOf({ mode: 'zebra', stripeCount: 0.5, axis: 'diagonal', contrast: -1 }), {
    mode: 'zebra',
    stripeCount: 1,
    axis: 'diagonal',
    contrast: 0,
    pullAxis: 'z',
    draftAngle: 3,
    curvatureScale: 0.5,
    curvatureMetric: 'mean',
  });
  assert.deepEqual(surfaceAnalysisOf({ mode: 'draft', pullAxis: '-y', draftAngle: 90 }), {
    mode: 'draft',
    stripeCount: 16,
    axis: 'horizontal',
    contrast: 0.92,
    pullAxis: '-y',
    draftAngle: 45,
    curvatureScale: 0.5,
    curvatureMetric: 'mean',
  });
  assert.deepEqual(surfaceAnalysisOf({ mode: 'draft', pullAxis: 'x', draftAngle: 0.01 }), {
    mode: 'draft',
    stripeCount: 16,
    axis: 'horizontal',
    contrast: 0.92,
    pullAxis: 'x',
    draftAngle: 0.1,
    curvatureScale: 0.5,
    curvatureMetric: 'mean',
  });
  assert.deepEqual(surfaceAnalysisOf({ mode: 'curvature', curvatureScale: 500 }), {
    mode: 'curvature',
    stripeCount: 16,
    axis: 'horizontal',
    contrast: 0.92,
    pullAxis: 'z',
    draftAngle: 3,
    curvatureScale: 100,
    curvatureMetric: 'mean',
  });
  assert.deepEqual(surfaceAnalysisOf({ mode: 'curvature', curvatureScale: 0.0001, curvatureMetric: 'gaussian' }), {
    mode: 'curvature',
    stripeCount: 16,
    axis: 'horizontal',
    contrast: 0.92,
    pullAxis: 'z',
    draftAngle: 3,
    curvatureScale: 0.01,
    curvatureMetric: 'gaussian',
  });

  assert.throws(() => surfaceAnalysisOf({ mode: 'curv' }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'zebra', axis: 'z' }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'zebra', stripeCount: 0 }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'zebra', stripeCount: Number.NaN }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'zebra', contrast: Number.POSITIVE_INFINITY }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'draft', pullAxis: 'w' }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'draft', draftAngle: 0 }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'curvature', curvatureScale: -1 }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
  assert.throws(() => surfaceAnalysisOf({ mode: 'curvature', curvatureMetric: 'bogus' }), err => err instanceof ViewerError && err.code === 'MATERIAL_INVALID');
});

test('packFrame preserves exact FRAME_BYTES and zero-overhead default layout across zebra, draft, and curvature modes', () => {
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
    for (let i = 0; i < baseU32.length; i++) {
      if (i === SHADOW_ACTIVE_U32_OFFSET + 2 || i === SHADOW_ACTIVE_U32_OFFSET + 3) continue;
      assert.equal(u32[i], baseU32[i], `unexpected mutation at u32[${i}]`);
    }
  }

  for (const [pullAxis, expectedCode] of [['z', 0], ['-z', 1], ['x', 2], ['-x', 3], ['y', 4], ['-y', 5]]) {
    const analysis = surfaceAnalysisOf({ mode: 'draft', pullAxis, draftAngle: 5 });
    const draft = packFrame(vp, cam, [{ kind: 'directional', direction: [-0.4, 0.6, -1] }], {}, null, [1, 1, 1, 0], null, null, null, undefined, analysis);
    const u32 = new Uint32Array(draft.buffer);
    assert.equal(u32[SHADOW_ACTIVE_U32_OFFSET + 2], 2 | (expectedCode << 8));
    assert.equal(u32[SHADOW_ACTIVE_U32_OFFSET + 3], Math.round(Math.sin((5 * Math.PI) / 180) * 65535));
  }

  for (const [metric, expectedCode] of [['mean', 0], ['gaussian', 1], ['max', 2], ['min', 3]]) {
    const curvAnalysis = surfaceAnalysisOf({ mode: 'curvature', curvatureScale: 1.5, curvatureMetric: metric });
    const curv = packFrame(vp, cam, [{ kind: 'directional', direction: [-0.4, 0.6, -1] }], {}, null, [1, 1, 1, 0], null, null, null, undefined, curvAnalysis);
    const curvU32 = new Uint32Array(curv.buffer);
    assert.equal(curvU32[SHADOW_ACTIVE_U32_OFFSET + 2], 3 | (expectedCode << 8));
    assert.equal(curvU32[SHADOW_ACTIVE_U32_OFFSET + 3], Math.round(1.5 * 256));
  }
});

test('surfaceWGSL integrates zebraShade, draftShade, and curvatureShade in uniform control flow before discard', () => {
  for (const code of [
    surfaceWGSL(),
    surfaceWGSL({ expression: 'vec3f(0.2, 0.4, 0.8)' }),
    surfaceWGSL(undefined, true),
  ]) {
    assert.match(code, /fn zebraIntegral\(x: f32\) -> f32/);
    assert.match(code, /fn zebraShade\(world: vec3f, n: vec3f\) -> vec3f/);
    assert.match(code, /fn draftShade\(world: vec3f, n: vec3f\) -> vec3f/);
    assert.match(code, /fn curvatureShade\(world: vec3f, n: vec3f\) -> vec3f/);
    const litStart = code.indexOf('fn litColor(');
    const analysisBranch = code.indexOf('if (analysisMode != 0u)', litStart);
    const zebraCall = code.indexOf('zebraShade(in.world, n)', analysisBranch);
    const draftCall = code.indexOf('draftShade(in.world, n)', analysisBranch);
    const curvCall = code.indexOf('curvatureShade(in.world, n)', analysisBranch);
    const firstDiscardInLit = code.indexOf('discard;', litStart);
    assert.ok(litStart > 0 && analysisBranch > litStart && zebraCall > analysisBranch && draftCall > analysisBranch && curvCall > analysisBranch);
    assert.ok(curvCall < firstDiscardInLit, 'all derivative-using analysis shaders must execute before any discard in litColor');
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
  assert.equal(viewer.surfaceAnalysis.mode, 'zebra');
  assert.equal(viewer.surfaceAnalysis.stripeCount, 20);
  assert.equal(viewer.surfaceAnalysis.axis, 'vertical');

  viewer.surfaceAnalysis = { mode: 'zebra', stripeCount: 20, axis: 'vertical', contrast: 0.95 };
  assert.equal(renders, 1, 'identical zebra update does not trigger redundant render');

  viewer.surfaceAnalysis = { mode: 'draft', pullAxis: 'z', draftAngle: 3 };
  assert.equal(renders, 2);
  assert.equal(viewer.surfaceAnalysis.mode, 'draft');

  viewer.surfaceAnalysis = { mode: 'curvature', curvatureScale: 0.8 };
  assert.equal(renders, 3);
  assert.equal(viewer.surfaceAnalysis.mode, 'curvature');
  assert.equal(viewer.surfaceAnalysis.curvatureMetric, 'mean');

  viewer.surfaceAnalysis = { mode: 'curvature', curvatureScale: 0.8, curvatureMetric: 'gaussian' };
  assert.equal(renders, 4);
  assert.equal(viewer.surfaceAnalysis.curvatureMetric, 'gaussian');

  viewer.surfaceAnalysis = null;
  assert.equal(renders, 5);
  assert.deepEqual(viewer.surfaceAnalysis, DEFAULT_SURFACE_ANALYSIS);
});
