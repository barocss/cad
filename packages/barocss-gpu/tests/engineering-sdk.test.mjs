import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENGINEERING_MATERIALS,
  STUDIO_LIGHTING_PRESETS,
  sampleEngineeringColormap,
  buildScalarVertexColors,
  createEngineeringStage,
} from '../dist/api/index.js';
import { part } from '../../barocss-cad/dist/api/index.js';

function createMockViewer() {
  const calls = [];
  return {
    calls,
    lights: null,
    clipPlane: null,
    camera: {
      position: [100, -100, 100],
      target: [0, 0, 0],
      up: [0, 0, 1],
      projection: 'perspective',
      fovY: 40,
    },
    clear() { calls.push(['clear']); },
    setBackground(b) { calls.push(['background', b]); },
    add(geometry, options) { calls.push(['add', geometry, options]); return { key: options?.name }; },
    fit() { calls.push(['fit']); },
    async pick(x, y) {
      calls.push(['pick', x, y]);
      return {
        mesh: { key: 'bracket_housing' },
        face: 3,
        instance: 0,
        point: [12.5, 8.0, 5.0],
      };
    },
  };
}

test('ENGINEERING_MATERIALS and STUDIO_LIGHTING_PRESETS expose calibrated engineering rigs (#1840)', () => {
  assert.equal(Object.keys(ENGINEERING_MATERIALS).length, 10);
  assert.equal(Object.keys(STUDIO_LIGHTING_PRESETS).length, 4);
  assert.ok(ENGINEERING_MATERIALS['aluminum-6061'].metallic > 0.85);
  assert.ok(ENGINEERING_MATERIALS['polycarbonate-clear'].opacity < 0.5);
  assert.equal(STUDIO_LIGHTING_PRESETS['studio-3point'].lights.length, 3);
});

test('sampleEngineeringColormap & buildScalarVertexColors produce bounded linear RGB colors', () => {
  for (const cmap of ['viridis', 'turbo', 'coolwarm']) {
    for (const t of [-0.5, 0, 0.25, 0.5, 0.75, 1, 1.5]) {
      const [r, g, b] = sampleEngineeringColormap(t, cmap);
      assert.ok(r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1, `out of bounds for ${cmap}@${t}`);
    }
  }
  const buf = buildScalarVertexColors([10, 50, 90], { colormap: 'turbo', min: 10, max: 90 });
  assert.equal(buf.length, 9);
  // Blue-ish low end vs red-ish high end
  assert.ok(buf[2] > buf[0], 'low end of turbo should be blue-dominant');
  assert.ok(buf[6] > buf[8], 'high end of turbo should be red-dominant');
});

test('EngineeringStage compiles CAD part, section plane, scalar overlay, stats, and exact topology pick', async () => {
  const bracket = part('bracket')
    .box({ w: 80, d: 40, h: 12 })
    .hole(b => b.faces().facing('+z'), { d: 10, x: 40, y: 20 });
  const mesh = bracket.meshes()[0];
  const vertCount = mesh.positions.length / 3;
  const stress = new Float32Array(vertCount);
  for (let i = 0; i < vertCount; i++) {
    stress[i] = Math.abs(mesh.positions[i * 3] - 40);
  }

  const stage = createEngineeringStage({
    lightingPreset: 'studio-3point',
    view: 'iso',
    projection: 'perspective',
  })
    .addPart('bracket_housing', mesh, { material: 'aluminum-6061', showEdges: true, instanceCount: 4 })
    .setSectionPlane({ axis: 'z', offset: 6, capColor: '#f5b938' })
    .setScalarOverlay('bracket_housing', stress, { colormap: 'turbo' });

  const stats = stage.getStats();
  assert.equal(stats.partCount, 1);
  assert.equal(stats.totalInstances, 4);
  assert.ok(stats.totalTriangles > 0);
  assert.equal(stats.sectionActive, true);
  assert.equal(stats.scalarOverlayParts, 1);
  assert.equal(stats.lightingPreset, 'studio-3point');

  const viewer = createMockViewer();
  const built = stage.mount(viewer);
  assert.ok(built.data.meshes.length >= 2, 'should include triangle mesh + crisp edge line mesh');
  assert.ok(built.data.meshes[0].colors instanceof Float32Array, 'should attach vertex scalar colors');
  assert.deepEqual(viewer.clipPlane, { normal: [0, 0, 1], offset: 6, cap: '#f5b938' });

  const hit = await stage.pickTopologyAt(viewer, 320, 240);
  assert.deepEqual(hit, {
    partId: 'bracket_housing',
    faceId: 3,
    instanceIndex: 0,
    worldPoint: [12.5, 8.0, 5.0],
  });

  // Clearing scalar overlay and section plane updates stats & viewer cleanly
  stage.clearScalarOverlay('bracket_housing').setSectionPlane(null);
  assert.equal(stage.getStats().scalarOverlayParts, 0);
  assert.equal(stage.getStats().sectionActive, false);
  stage.mount(viewer);
  assert.equal(viewer.clipPlane, null);
});
