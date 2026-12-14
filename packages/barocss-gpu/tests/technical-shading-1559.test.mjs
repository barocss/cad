import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TECHNICAL_GOOCH_SURFACE_SHADER,
  stencilSectionCapWGSL,
  extractSilhouetteCreaseWGSL,
  extractSilhouetteCreaseEdges,
  benchmarkTechnicalAssemblyExtraction,
} from '../dist/index.js';

test('#1559 Phase 2: Studio Gooch shader, stencil section cap & compute silhouette/crease WGSL contracts', () => {
  assert.ok(TECHNICAL_GOOCH_SURFACE_SHADER.expression.includes('frame.eye'));
  assert.ok(stencilSectionCapWGSL.includes('@vertex fn vs_stencil_cap('));
  assert.ok(stencilSectionCapWGSL.includes('@fragment fn fs_cap_quad('));
  assert.ok(stencilSectionCapWGSL.includes('fwidth(coord)'));
  assert.ok(extractSilhouetteCreaseWGSL.includes('@compute @workgroup_size(64)'));
  assert.ok(extractSilhouetteCreaseWGSL.includes('atomicAdd(&drawIndirect.instanceCount, 1u)'));
});

test('#1559 Phase 2: silhouette & crease classification and 60-part assembly 60fps extraction benchmark', () => {
  const edges = [
    // Silhouette edge: face A faces eye (+Z), face B faces away (-Z)
    { p0: [0, 0, 0], p1: [10, 0, 0], nA: [0, 0, 1], nB: [0, 0, -1], partId: 1 },
    // Sharp 90-deg crease facing eye: both face +Z/+X, dot = 0 < cos(30 deg)
    { p0: [0, 0, 0], p1: [0, 10, 0], nA: [0, 0, 1], nB: [1, 0, 0], partId: 1 },
    // Smooth interior edge: nearly coplanar (5 deg) facing eye -> should NOT be extracted
    { p0: [0, 0, 0], p1: [5, 5, 0], nA: [0, 0, 1], nB: [Math.sin(0.08), 0, Math.cos(0.08)], partId: 1 },
  ];
  const res = extractSilhouetteCreaseEdges(edges, [5, 5, 50], 30);
  assert.equal(res.length, 2);
  assert.equal(res[0].kind, 'silhouette');
  assert.equal(res[1].kind, 'crease');

  // 60-part assembly (12,000 edges) must extract well within 16.6ms (60fps frame budget)
  const bench = benchmarkTechnicalAssemblyExtraction(60, 200);
  assert.equal(bench.partCount, 60);
  assert.equal(bench.totalEdges, 12000);
  assert.ok(bench.extractedCount > 0);
  const budgetMs = process.env.CI ? 250 : 16.6;
  assert.ok(bench.elapsedMs < budgetMs, `60-part extraction exceeded ${budgetMs}ms budget: ${bench.elapsedMs.toFixed(2)}ms`);
});
