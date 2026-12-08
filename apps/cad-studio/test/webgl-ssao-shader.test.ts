import test from 'node:test';
import assert from 'node:assert/strict';
import { AO_COMPOSITE_FS, AO_FS } from '../src/viewport/renderer';

test('WebGL2 SSAO pass 1 rotates and stratifies the spiral per pixel with radial falloff', () => {
  assert.match(AO_FS, /gl_FragCoord\.x/, 'AO_FS must compute per-pixel noise from gl_FragCoord');
  assert.match(AO_FS, /turn\s*=\s*ign\s*\*\s*6\.2831853/, 'AO_FS must rotate the sampling spiral per pixel');
  assert.match(AO_FS, /ang\s*=\s*float\(i\)\s*\*\s*2\.39996\s*\+\s*turn/, 'AO_FS must apply per-pixel turn to golden-angle taps');
  assert.match(AO_FS, /falloff\s*=\s*1\.0\s*-\s*smoothstep/, 'AO_FS must attenuate occlusion by radial distance to prevent flat halos');
  assert.doesNotMatch(AO_FS, /uniform\s+sampler2D\s+uColor/, 'AO_FS pass 1 should write scalar AO into an offscreen buffer for denoising');
});

test('WebGL2 SSAO pass 2 applies depth-aware bilateral blur before compositing colour', () => {
  assert.match(AO_COMPOSITE_FS, /uniform\s+sampler2D\s+uColor/, 'AO_COMPOSITE_FS composites resolved scene colour');
  assert.match(AO_COMPOSITE_FS, /uniform\s+sampler2D\s+uAo/, 'AO_COMPOSITE_FS samples the raw SSAO buffer');
  assert.match(AO_COMPOSITE_FS, /uniform\s+sampler2D\s+uDepth/, 'AO_COMPOSITE_FS uses linear depth for edge-stopping bilateral weights');
  assert.match(AO_COMPOSITE_FS, /depthScale/, 'AO_COMPOSITE_FS must stop blur across sharp CAD depth discontinuities');
});
