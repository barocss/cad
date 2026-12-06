import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `export { Viewer } from './packages/barocss-viewer/src/index.ts';
export { isProjectedPointOccluded } from './apps/cad-viewer/inspection-distance.js';`,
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

const temp = await mkdtemp(tmpdir() + '/cad-viewer-pin-occlusion-');
let api;
try {
  await writeFile(temp + '/test.mjs', built.outputFiles[0].contents);
  api = await import(pathToFileURL(temp + '/test.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}

globalThis.HTMLCanvasElement = class {
  width = 800;
  height = 480;
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 480 }; }
};

test('#1539 measurement pin occlusion detects blocking front surface and clears when unoccluded', () => {
  const source = `@model stacked_planes {
    version: 0;
    length-unit: mm;
    @surface #back_plane {
      type: nurbs;
      degree-u: 1; degree-v: 1;
      knots-u: [0, 0, 1, 1];
      knots-v: [0, 0, 1, 1];
      control-points: [[[-10, -10, 0], [-10, 10, 0]], [[10, -10, 0], [10, 10, 0]]];
      weights: [[1, 1], [1, 1]];
    }
    @surface #front_plane {
      type: nurbs;
      degree-u: 1; degree-v: 1;
      knots-u: [0, 0, 1, 1];
      knots-v: [0, 0, 1, 1];
      control-points: [[[-10, -10, 10], [-10, 10, 10]], [[10, -10, 10], [10, 10, 10]]];
      weights: [[1, 1], [1, 1]];
    }
  }`;

  const presenter = { show() {} };
  const viewer = new api.Viewer(
    new HTMLCanvasElement(),
    { mmToSceneUnit: 0.1, background: [0, 0, 0] },
    presenter,
  );
  viewer.loadNative(source, { sourceVersion: 0, countU: 4, countV: 4 });
  // Camera at +Z looking toward origin -> front_plane (z=10) sits in front of back_plane (z=0)
  viewer.setView({
    eye: [0, 0, 5],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovY: 45,
    near: 0.01,
    far: 100,
  });

  const frontPin = viewer.projectNativePoint({
    kind: 'surface',
    modelId: 'stacked_planes',
    surfaceId: 'front_plane',
    u: 0.5,
    v: 0.5,
  });
  const backPin = viewer.projectNativePoint({
    kind: 'surface',
    modelId: 'stacked_planes',
    surfaceId: 'back_plane',
    u: 0.5,
    v: 0.5,
  });
  assert.ok(frontPin && backPin);
  assert.equal(api.isProjectedPointOccluded(viewer, frontPin), false, 'front surface pin should be visible');
  assert.equal(api.isProjectedPointOccluded(viewer, backPin), true, 'back surface pin should be occluded by front plane');

  // Hide front_plane -> back_plane pin is no longer occluded
  viewer.setVisibleGeometry([{ kind: 'surface', modelId: 'stacked_planes', surfaceId: 'back_plane' }]);
  const backPinUnoccluded = viewer.projectNativePoint({
    kind: 'surface',
    modelId: 'stacked_planes',
    surfaceId: 'back_plane',
    u: 0.5,
    v: 0.5,
  });
  assert.ok(backPinUnoccluded);
  assert.equal(api.isProjectedPointOccluded(viewer, backPinUnoccluded), false, 'pin becomes visible when blocker is hidden');
});

test('#1539 thin 0.05 mm planar cover remains occluded across zoom levels', () => {
  const source = `@model thin_cover {
    version: 0;
    length-unit: mm;
    @surface #back_plane {
      type: nurbs;
      degree-u: 1; degree-v: 1;
      knots-u: [0, 0, 1, 1];
      knots-v: [0, 0, 1, 1];
      control-points: [[[-10, -10, 0], [-10, 10, 0]], [[10, -10, 0], [10, 10, 0]]];
      weights: [[1, 1], [1, 1]];
    }
    @surface #front_plane {
      type: nurbs;
      degree-u: 1; degree-v: 1;
      knots-u: [0, 0, 1, 1];
      knots-v: [0, 0, 1, 1];
      control-points: [[[-10, -10, 0.05], [-10, 10, 0.05]], [[10, -10, 0.05], [10, 10, 0.05]]];
      weights: [[1, 1], [1, 1]];
    }
  }`;

  const viewer = new api.Viewer(
    new HTMLCanvasElement(),
    { mmToSceneUnit: 0.1, background: [0, 0, 0] },
    { show() {} },
  );
  viewer.loadNative(source, { sourceVersion: 0, countU: 4, countV: 4 });

  for (const eyeZ of [0.5, 5, 25]) {
    viewer.setView({
      eye: [0, 0, eyeZ],
      target: [0, 0, 0],
      up: [0, 1, 0],
      fovY: 45,
      near: 0.01,
      far: 200,
    });
    const backPin = viewer.projectNativePoint({
      kind: 'surface',
      modelId: 'thin_cover',
      surfaceId: 'back_plane',
      u: 0.5,
      v: 0.5,
    });
    const frontPin = viewer.projectNativePoint({
      kind: 'surface',
      modelId: 'thin_cover',
      surfaceId: 'front_plane',
      u: 0.5,
      v: 0.5,
    });
    assert.ok(backPin && frontPin);
    assert.equal(api.isProjectedPointOccluded(viewer, frontPin), false, `front pin visible at eyeZ=${eyeZ}`);
    assert.equal(api.isProjectedPointOccluded(viewer, backPin), true, `back pin occluded by 0.05mm cover at eyeZ=${eyeZ}`);
  }
});

test('#1539 isolated curved trough center pin does not falsely self-occlude at coarse tessellation', () => {
  const source = `@model curved_trough {
    version: 0;
    length-unit: mm;
    @surface #trough {
      type: nurbs;
      degree-u: 2; degree-v: 1;
      knots-u: [0, 0, 0, 1, 1, 1];
      knots-v: [0, 0, 1, 1];
      control-points: [
        [[-10, -10, 4], [-10, 10, 4]],
        [[0, -10, -4], [0, 10, -4]],
        [[10, -10, 4], [10, 10, 4]]
      ];
      weights: [[1, 1], [1, 1], [1, 1]];
    }
  }`;

  for (const countU of [4, 8]) {
    const viewer = new api.Viewer(
      new HTMLCanvasElement(),
      { mmToSceneUnit: 0.1, background: [0, 0, 0] },
      { show() {} },
    );
    viewer.loadNative(source, { sourceVersion: 0, countU, countV: 4 });
    viewer.setView({
      eye: [0, 0, 5],
      target: [0, 0, 0],
      up: [0, 1, 0],
      fovY: 45,
      near: 0.01,
      far: 100,
    });
    const centerPin = viewer.projectNativePoint({
      kind: 'surface',
      modelId: 'curved_trough',
      surfaceId: 'trough',
      u: 0.5,
      v: 0.5,
    });
    assert.ok(centerPin);
    assert.equal(
      api.isProjectedPointOccluded(viewer, centerPin),
      false,
      `isolated trough center pin must remain visible at countU=${countU}`,
    );
  }
});

test('#1539 isProjectedPointOccluded safely returns false for minimal mocks or throwing pickers', () => {
  assert.equal(api.isProjectedPointOccluded(null, null), false);
  assert.equal(api.isProjectedPointOccluded({}, { xCss: 10, yCss: 10, displayPositionScene: [0, 0, 0] }), false);
  const throwingViewer = {
    getState: () => ({ camera: { eye: [0, 0, 5] } }),
    pick: () => { throw new Error('GPU context lost'); },
  };
  assert.equal(api.isProjectedPointOccluded(throwingViewer, { xCss: 10, yCss: 10, displayPositionScene: [0, 0, 0] }), false);
});
