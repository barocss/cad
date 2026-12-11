import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '../../..');

async function loadViewerWithWebGpuFailure(t) {
  const temp = await mkdtemp(join(tmpdir(), 'barocss-viewer-fallback-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outfile = join(temp, 'viewer.mjs');
  const built = await build({
    stdin: {
      contents: `export * from './packages/barocss-viewer/src/index.ts';`,
      resolveDir: root,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [{
      name: 'stub-webgpu-fail',
      setup(builder) {
        builder.onResolve({ filter: /^@barocss\/gpu\/viewer$/ }, () => ({
          path: 'webgpu-fail',
          namespace: 'webgpu-fail',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'webgpu-fail' }, () => ({
          contents: `
            export async function createViewer() {
              throw new Error('WebGPU is not exposed in this browser');
            }
            export function detectGpuCapabilities() {
              return { webgpuApi: false, webgpuAdapter: false, webgl2: false, recommendedBackend: '2d-hlr', limits: null, reason: 'no webgpu' };
            }
            export async function probeGpuCapabilities() {
              return detectGpuCapabilities();
            }
            export class ImageTexture {}
            export class Mesh {}
            export function multiply(a) { return a; }
            export function packColorMap(c) { return c; }
          `,
          loader: 'js',
        }));
      },
    }],
  });
  await writeFile(outfile, built.outputFiles[0].contents);
  return import(pathToFileURL(outfile).href);
}

function makeFakeWebGL2Context(width, height) {
  let drawCalls = 0;
  let cleared = 0;
  let deletedProgram = false;
  return {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    UNSIGNED_INT: 0x1405,
    TRIANGLES: 0x0004,
    LINES: 0x0001,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    get drawCalls() { return drawCalls; },
    get cleared() { return cleared; },
    get deletedProgram() { return deletedProgram; },
    createShader() { return {}; },
    shaderSource() {},
    compileShader() {},
    getShaderParameter() { return true; },
    deleteShader() {},
    createProgram() { return {}; },
    attachShader() {},
    linkProgram() {},
    getProgramParameter() { return true; },
    deleteProgram() { deletedProgram = true; },
    getUniformLocation(_p, name) { return { name }; },
    createVertexArray() { return {}; },
    bindVertexArray() {},
    deleteVertexArray() {},
    createBuffer() { return {}; },
    bindBuffer() {},
    bufferData() {},
    deleteBuffer() {},
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    viewport() {},
    clearColor() {},
    enable() {},
    disable() {},
    clear() { cleared += 1; },
    useProgram() {},
    uniformMatrix4fv() {},
    uniform3f() {},
    uniform4f() {},
    uniform1f() {},
    uniform1i() {},
    drawElements() { drawCalls += 1; },
    readPixels(_x, _y, w, h, _fmt, _type, out) {
      assert.equal(w, width);
      assert.equal(h, height);
      out.fill(200);
    },
  };
}

function makeFake2DContext(width, height) {
  let fillRectCalls = 0;
  let fillPolyCalls = 0;
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    get fillRectCalls() { return fillRectCalls; },
    get fillPolyCalls() { return fillPolyCalls; },
    fillRect() { fillRectCalls += 1; },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() { fillPolyCalls += 1; },
    stroke() {},
    getImageData(_x, _y, w, h) {
      assert.equal(w, width);
      assert.equal(h, height);
      return { data: new Uint8ClampedArray(w * h * 4).fill(180) };
    },
  };
}

function makeBoxDisplayMesh() {
  return {
    version: 0,
    sourceFrame: 'right-handed-z-up',
    sourceUnit: 'mm',
    revision: 1,
    bodies: [{
      bodyId: 'bracket_0',
      positions: new Float32Array([
        0, 0, 0, 20, 0, 0, 20, 10, 0, 0, 10, 0,
        0, 0, 15, 20, 0, 15, 20, 10, 15, 0, 10, 15,
      ]),
      normals: new Float32Array([
        0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
        0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
      ]),
      indices: new Uint32Array([
        0, 1, 2, 0, 2, 3,
        4, 5, 6, 4, 6, 7,
      ]),
    }],
  };
}

class FakeCanvas extends EventTarget {
  constructor(width, height, contexts) {
    super();
    this.width = width;
    this.height = height;
    this._contexts = contexts;
  }
  getContext(kind) {
    return this._contexts[kind] ?? null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.width, height: this.height };
  }
}

test('createUniversalViewer degrades WebGPU -> WebGL2 automatically and renders display meshes (#3362)', async t => {
  const prevCanvas = globalThis.HTMLCanvasElement;
  globalThis.HTMLCanvasElement = FakeCanvas;
  t.after(() => { globalThis.HTMLCanvasElement = prevCanvas; });

  const mod = await loadViewerWithWebGpuFailure(t);
  const gl = makeFakeWebGL2Context(320, 240);
  const canvas = new FakeCanvas(320, 240, { webgl2: gl });
  const selected = [];

  const viewer = await mod.createUniversalViewer(canvas, {
    mmToSceneUnit: 0.01,
    background: [0.95, 0.96, 0.98],
    onBackendSelected: (backend, reason) => selected.push({ backend, reason }),
  });

  assert.equal(viewer.getBackend(), 'webgl2');
  assert.equal(selected.length, 1);
  assert.equal(selected[0].backend, 'webgl2');
  assert.match(selected[0].reason ?? '', /WebGPU unavailable/);

  viewer.loadDisplayMeshes(makeBoxDisplayMesh());
  assert.ok(gl.drawCalls >= 1, 'expected WebGL2 drawElements call');
  const pixels = await viewer.readPixels();
  assert.equal(pixels.length, 320 * 240 * 4);
  assert.equal(pixels[0], 200);

  viewer.dispose();
  assert.equal(gl.deletedProgram, true);
});

test('createUniversalViewer degrades WebGPU -> WebGL2 -> 2D Canvas when WebGL2 is also absent (#3362)', async t => {
  const prevCanvas = globalThis.HTMLCanvasElement;
  globalThis.HTMLCanvasElement = FakeCanvas;
  t.after(() => { globalThis.HTMLCanvasElement = prevCanvas; });

  const mod = await loadViewerWithWebGpuFailure(t);
  const ctx2d = makeFake2DContext(200, 150);
  const canvas = new FakeCanvas(200, 150, { '2d': ctx2d });

  const viewer = await mod.createUniversalViewer(canvas, {
    mmToSceneUnit: 0.01,
    background: [0.94, 0.95, 0.97],
  });

  assert.equal(viewer.getBackend(), '2d-canvas');
  viewer.loadDisplayMeshes(makeBoxDisplayMesh());
  assert.ok(ctx2d.fillRectCalls >= 1);
  assert.ok(ctx2d.fillPolyCalls >= 1);

  const pixels = await viewer.readPixels();
  assert.equal(pixels.length, 200 * 150 * 4);
  assert.equal(pixels[0], 180);
  viewer.dispose();
});

test('createViewer preserves strict WebGPU error when fallback is omitted (default none)', async t => {
  const prevCanvas = globalThis.HTMLCanvasElement;
  globalThis.HTMLCanvasElement = FakeCanvas;
  t.after(() => { globalThis.HTMLCanvasElement = prevCanvas; });

  const mod = await loadViewerWithWebGpuFailure(t);
  const canvas = new FakeCanvas(160, 120, {});
  await assert.rejects(
    () => mod.createViewer(canvas, { mmToSceneUnit: 0.01, background: [0.94, 0.95, 0.97] }),
    /WebGPU is not exposed/,
  );
});

test('renderDisplayMeshesSvg produces pure SSR-safe SVG without DOM/GPU globals (#3362)', async t => {
  const mod = await loadViewerWithWebGpuFailure(t);
  const svg = mod.renderDisplayMeshesSvg(makeBoxDisplayMesh(), {
    width: 400,
    height: 300,
    mmToSceneUnit: 0.01,
  });
  assert.ok(svg.startsWith('<svg '), 'must start with <svg');
  assert.ok(svg.includes('data-viewer-fallback="svg"'));
  assert.ok(svg.includes('data-body-id="bracket_0"'));
  assert.ok(svg.includes('<polygon '), 'must contain projected shaded triangles');
  assert.ok(svg.endsWith('</svg>'));
});
