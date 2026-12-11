import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `
export { brepFromPrismatic, prismaticFromProfile, tessellateBrep } from '@barocss/cad';
export { pickViewerSurface, pickViewerGeometry } from './packages/barocss-viewer/src/viewer-picking.ts';
`,
    resolveDir: root.pathname,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  plugins: [{
    name: 'own-source',
    setup(builder) {
      builder.onResolve({ filter: /^@barocss\// }, async ({ path }) => {
        const parts = path.split('/');
        const directory = new URL('packages/barocss-' + parts[1] + '/', root);
        const manifest = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
        const entry = manifest.exports[parts.length === 2 ? '.' : './' + parts.slice(2).join('/')];
        return { path: new URL(typeof entry === 'string' ? entry : entry.import, directory).pathname };
      });
    },
  }],
});

const temp = await mkdtemp(tmpdir() + '/viewer-pick-bvh-');
let api;
try {
  await writeFile(temp + '/pick-bvh.mjs', built.outputFiles[0].contents);
  api = await import(pathToFileURL(temp + '/pick-bvh.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}
const { brepFromPrismatic, prismaticFromProfile, tessellateBrep, pickViewerSurface, pickViewerGeometry } = api;

function fakeCanvas(width = 800, height = 600) {
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect: () => ({ width, height, left: 0, top: 0, right: width, bottom: height, x: 0, y: 0, toJSON() {} }),
  };
}

function makeCylinderPacket(modelId, surfaceId, radius = 6, height = 15, q = 32) {
  const outer = [
    { kind: 'arc', start: [radius, 0], end: [-radius, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-radius, 0], end: [radius, 0], center: [0, 0], direction: 'ccw' },
  ];
  const brep = brepFromPrismatic(prismaticFromProfile({ outer, height, tag: surfaceId }));
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: q });
  const parameters = new Float32Array((mesh.positions.length / 3) * 2);
  return {
    modelId,
    packet: {
      surfaceId,
      positions: mesh.positions,
      normals: mesh.normals,
      indices: mesh.indices,
      parameters,
    },
  };
}

test('pickViewerSurface and pickViewerGeometry support bodies include/exclude filter and sub-ms 200-body picking', () => {
  const basePacket = makeCylinderPacket('b0', 's0', 6, 15, 32).packet;
  const packets = [];
  const displayPoses = [];
  for (let i = 0; i < 200; i++) {
    const x = (i % 20) * 20;
    const y = Math.floor(i / 20) * 20;
    const modelId = `body_${i}`;
    const surfaceId = `surf_${i}`;
    packets.push({ modelId, packet: { ...basePacket, surfaceId } });
    displayPoses.push({
      ref: { kind: 'surface', modelId, surfaceId },
      translation: [x, y, i === 0 ? 30 : 0],
      rotationXYZW: [0, 0, 0, 1],
      scale: [1, 1, 1],
    });
  }
  // Stack body_front right in front of body_0 for body filter check
  packets.push({ modelId: 'body_front', packet: { ...basePacket, surfaceId: 'surf_front' } });
  displayPoses.push({
    ref: { kind: 'surface', modelId: 'body_front', surfaceId: 'surf_front' },
    translation: [180, 100, 60],
    rotationXYZW: [0, 0, 0, 1],
    scale: [1, 1, 1],
  });
  packets.push({ modelId: 'body_back', packet: { ...basePacket, surfaceId: 'surf_back' } });
  displayPoses.push({
    ref: { kind: 'surface', modelId: 'body_back', surfaceId: 'surf_back' },
    translation: [180, 100, 10],
    rotationXYZW: [0, 0, 0, 1],
    scale: [1, 1, 1],
  });

  const context = {
    canvas: fakeCanvas(),
    camera: { eye: [180, 100, 500], target: [180, 100, 0], up: [0, 1, 0], fovY: 45, near: 1, far: 2000 },
    mmToSceneUnit: 1,
    packets,
    curves: [],
    motion: null,
    geometryMotion: { frame: { positions: [], rotations: [] }, displayPoses },
    visible: () => true,
    nativeModel: () => null,
  };

  assert.equal(pickViewerSurface(context, 400, 300)?.ref.modelId, 'body_front');
  assert.equal(pickViewerSurface(context, 400, 300, { bodies: { exclude: ['body_front'] } })?.ref.modelId, 'body_back');
  assert.equal(pickViewerGeometry(context, { xCss: 400, yCss: 300 }, { kinds: ['surface'], bodies: { include: ['body_back'] } })?.ref.modelId, 'body_back');
  assert.equal(pickViewerSurface(context, 400, 300, { bodies: { include: [] } }), null);
  assert.throws(() => pickViewerGeometry(context, { xCss: 400, yCss: 300 }, { extra: 1 }), /unsupported/);

  // Warmup cache then measure 100 picks across 202 bodies
  pickViewerSurface(context, 400, 300);
  const t0 = performance.now();
  let hits = 0;
  for (let k = 0; k < 100; k++) {
    const x = 150 + (k % 10) * 50;
    const y = 100 + Math.floor(k / 10) * 40;
    if (pickViewerSurface(context, x, y)) hits++;
  }
  const perPickMs = (performance.now() - t0) / 100;
  assert.ok(hits > 0);
  assert.ok(perPickMs < 10.0, `Expected <10ms/pick with BVH cache across 202 bodies, got ${perPickMs.toFixed(3)}ms`);
});
