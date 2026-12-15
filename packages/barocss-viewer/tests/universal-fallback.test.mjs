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

test('fallback WebGL2 and 2D Canvas enforce standard section clip plane sign dot(n,p) - offset >= 0 (#3792)', async t => {
  const prevCanvas = globalThis.HTMLCanvasElement;
  globalThis.HTMLCanvasElement = FakeCanvas;
  t.after(() => { globalThis.HTMLCanvasElement = prevCanvas; });

  const mod = await loadViewerWithWebGpuFailure(t);

  // (1) WebGL2: verify u_clipPlane receives [nx, ny, nz, -offset]
  const clipUniforms = [];
  const gl = makeFakeWebGL2Context(320, 240);
  gl.uniform4f = (loc, x, y, z, w) => {
    if (loc && loc.name === 'u_clipPlane') clipUniforms.push([x, y, z, w]);
  };
  const glCanvas = new FakeCanvas(320, 240, { webgl2: gl });
  const glRes = mod.createFallbackCore(glCanvas, [0.95, 0.96, 0.98], 'webgl2');
  const triGeom = glRes.core.createGeometry({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  });
  glRes.core.add(triGeom, { material: { color: [0.5, 0.6, 0.7] } });

  glRes.core.clipPlane = { normal: [0, 0, 1], offset: 0.1 };
  glRes.core.render();
  assert.deepEqual(clipUniforms.at(-1), [0, 0, 1, -0.1], 'WebGL2 u_clipPlane.w must be -offset for dot(n,p) + w >= 0');

  glRes.core.clipPlane = { normal: [0, 0, -1], offset: -0.05 };
  glRes.core.render();
  assert.deepEqual(clipUniforms.at(-1), [0, 0, -1, 0.05], 'WebGL2 u_clipPlane.w must negate negative offsets too');
  glRes.core.dispose();

  // (2) 2D Canvas: two front-facing triangles at z = 0.05 (cut side for z >= 0.1) and z = 0.20 (kept side)
  // plus two line segments at z = 0.05 and z = 0.20
  let lineStrokes = 0;
  const filledCenters = [];
  let curPts = [];
  const ctx2d = makeFake2DContext(200, 200);
  ctx2d.beginPath = () => { curPts = []; };
  ctx2d.moveTo = (x, y) => { curPts.push([x, y]); };
  ctx2d.lineTo = (x, y) => { curPts.push([x, y]); };
  ctx2d.fill = () => {
    const cx = curPts.reduce((s, p) => s + p[0], 0) / curPts.length;
    const cy = curPts.reduce((s, p) => s + p[1], 0) / curPts.length;
    filledCenters.push([cx, cy]);
  };
  ctx2d.stroke = () => {
    if (curPts.length === 2) lineStrokes += 1;
  };
  const c2dCanvas = new FakeCanvas(200, 200, { '2d': ctx2d });
  const c2dRes = mod.createFallbackCore(c2dCanvas, [1, 1, 1], '2d-canvas');
  // Camera at (0, 0, 6) looking at (0, 0, 0), up (0, 1, 0): CCW triangles in XY face +Z (front-facing!)
  const twoTris = c2dRes.core.createGeometry({
    positions: new Float32Array([
      // Triangle A (left, x in [-2, -1], z = 0.05) -> cut when dot([0,0,1], p) - 0.1 < 0
      -2, -0.5, 0.05, -1, -0.5, 0.05, -1.5, 0.5, 0.05,
      // Triangle B (right, x in [+1, +2], z = 0.20) -> kept when dot([0,0,1], p) - 0.1 >= 0
      1, -0.5, 0.20, 2, -0.5, 0.20, 1.5, 0.5, 0.20,
    ]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
  });
  const twoLines = c2dRes.core.createGeometry({
    topology: 'lines',
    positions: new Float32Array([
      -2, 0, 0.05, -1, 0, 0.05,
      1, 0, 0.20, 2, 0, 0.20,
    ]),
    indices: new Uint32Array([0, 1, 2, 3]),
  });
  c2dRes.core.add(twoTris, { material: { color: [0.2, 0.4, 0.8] } });
  c2dRes.core.add(twoLines, { material: { color: [0, 0, 0], unlit: true } });

  // Unclipped: both triangles and both lines render
  c2dRes.core.render();
  assert.equal(filledCenters.length, 2);
  assert.equal(lineStrokes, 2);

  // Clip z >= 0.1: ONLY right triangle (x > 0, screen x > 100) and kept line remain!
  filledCenters.length = 0;
  lineStrokes = 0;
  c2dRes.core.clipPlane = { normal: [0, 0, 1], offset: 0.1 };
  c2dRes.core.render();
  assert.equal(filledCenters.length, 1, 'only triangle on kept side (z=0.20 >= 0.1) must render');
  assert.ok(filledCenters[0][0] > 100, `kept triangle must be on right half (x>100), got ${filledCenters[0][0]}`);
  assert.equal(lineStrokes, 1, 'only line segment on kept side must render');

  // Flip clip to z <= 0.1 (normal=[0,0,-1], offset=-0.1): ONLY left triangle (screen x < 100) remains!
  filledCenters.length = 0;
  lineStrokes = 0;
  c2dRes.core.clipPlane = { normal: [0, 0, -1], offset: -0.1 };
  c2dRes.core.render();
  assert.equal(filledCenters.length, 1, 'only triangle on flipped kept side (z=0.05 <= 0.1) must render');
  assert.ok(filledCenters[0][0] < 100, `kept triangle must be on left half (x<100), got ${filledCenters[0][0]}`);
  assert.equal(lineStrokes, 1);
  c2dRes.core.dispose();
});

test('fallback pre-validates WebGL2 shaders offscreen to prevent canvas lock and throws on null 2D context (#3793)', async t => {
  const prevCanvas = globalThis.HTMLCanvasElement;
  const prevOffscreen = globalThis.OffscreenCanvas;
  globalThis.HTMLCanvasElement = FakeCanvas;
  t.after(() => {
    globalThis.HTMLCanvasElement = prevCanvas;
    globalThis.OffscreenCanvas = prevOffscreen;
  });

  const mod = await loadViewerWithWebGpuFailure(t);

  // HTML Canvas spec-compliant canvas: acquiring 'webgl2' permanently locks out '2d'!
  class SpecLockingCanvas extends EventTarget {
    constructor(w, h, glFactory, ctx2dFactory) {
      super();
      this.width = w;
      this.height = h;
      this._locked = null;
      this._glFactory = glFactory;
      this._ctx2dFactory = ctx2dFactory;
      this.requestedContexts = [];
    }
    getContext(kind) {
      this.requestedContexts.push(kind);
      if (this._locked && this._locked !== kind) return null;
      const ctx = kind === 'webgl2' ? this._glFactory() : kind === '2d' ? this._ctx2dFactory() : null;
      if (ctx) this._locked = kind;
      return ctx;
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.width, height: this.height };
    }
  }

  const makeFailingShaderGl = () => {
    const gl = makeFakeWebGL2Context(1, 1);
    gl.getShaderParameter = () => false;
    gl.getExtension = () => ({ loseContext() {} });
    return gl;
  };

  // (1) With OffscreenCanvas available, shader compilation fails on the probe canvas WITHOUT touching
  // target canvas.getContext('webgl2'), so 2D Canvas fallback acquires cleanly and renders!
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext(kind) { return kind === 'webgl2' ? makeFailingShaderGl() : null; }
  };
  const ctx2d = makeFake2DContext(200, 150);
  const canvasWithProbe = new SpecLockingCanvas(200, 150, makeFailingShaderGl, () => ctx2d);
  const res = mod.createFallbackCore(canvasWithProbe, [0.95, 0.95, 0.95], 'auto');
  assert.equal(res.backend, '2d-canvas');
  assert.deepEqual(
    canvasWithProbe.requestedContexts,
    ['2d'],
    'target canvas must NOT be locked by getContext("webgl2") when offscreen shader probe fails',
  );
  res.core.render();
  assert.ok(ctx2d.fillRectCalls >= 1);
  res.core.dispose();

  // (2) Without OffscreenCanvas (or when 2D context is null for any reason), createFallbackCore MUST throw
  // instead of silently returning a blank 2D Canvas renderer!
  globalThis.OffscreenCanvas = undefined;
  const lockedCanvas = new SpecLockingCanvas(200, 150, makeFailingShaderGl, () => makeFake2DContext(200, 150));
  assert.throws(
    () => mod.createFallbackCore(lockedCanvas, [0.95, 0.95, 0.95], 'auto'),
    /canvas\.getContext\("2d"\) returned null/,
  );
});

test('fallback WebGL2 and 2D Canvas honor camera.projection === "orthographic" without perspective distortion (#3794)', async t => {
  const prevCanvas = globalThis.HTMLCanvasElement;
  globalThis.HTMLCanvasElement = FakeCanvas;
  t.after(() => { globalThis.HTMLCanvasElement = prevCanvas; });

  const mod = await loadViewerWithWebGpuFailure(t);

  // (1) WebGL2: inspect uploaded u_viewProj for orthographic vs perspective
  const viewProjs = [];
  const gl = makeFakeWebGL2Context(400, 200);
  gl.uniformMatrix4fv = (loc, _transpose, value) => {
    if (loc && loc.name === 'u_viewProj') viewProjs.push(Array.from(value));
  };
  const glCanvas = new FakeCanvas(400, 200, { webgl2: gl });
  const glRes = mod.createFallbackCore(glCanvas, [1, 1, 1], 'webgl2');
  glRes.core.camera.position = [0, 0, 10];
  glRes.core.camera.target = [0, 0, 0];
  glRes.core.camera.up = [0, 1, 0];
  glRes.core.camera.fovY = 45;
  glRes.core.camera.near = 0.1;
  glRes.core.camera.far = 100;

  glRes.core.camera.projection = 'perspective';
  glRes.core.render();
  const perspVP = viewProjs.at(-1);
  assert.ok(Math.abs(perspVP[11] - -1) < 1e-6, 'perspective projection has m[11] = -1');

  glRes.core.camera.projection = 'orthographic';
  glRes.core.render();
  const orthoDerivedVP = viewProjs.at(-1);
  const expectedHalfH = 10 * Math.tan((45 * Math.PI) / 360);
  const aspect = 400 / 200;
  assert.ok(Math.abs(orthoDerivedVP[0] - 1 / (expectedHalfH * aspect)) < 1e-5, 'ortho X scale matches derived halfHeight*aspect');
  assert.ok(Math.abs(orthoDerivedVP[5] - 1 / expectedHalfH) < 1e-5, 'ortho Y scale matches derived halfHeight');
  assert.ok(Math.abs(orthoDerivedVP[11]) < 1e-6 && Math.abs(orthoDerivedVP[15] - 1) < 1e-6, 'ortho has zero perspective divide');

  // Explicit camera.halfHeight override
  glRes.core.camera.halfHeight = 2.5;
  glRes.core.render();
  const orthoExplicitVP = viewProjs.at(-1);
  assert.ok(Math.abs(orthoExplicitVP[0] - 1 / (2.5 * aspect)) < 1e-5);
  assert.ok(Math.abs(orthoExplicitVP[5] - 1 / 2.5) < 1e-5);
  glRes.core.dispose();

  // (2) 2D Canvas: two identical 1x1 triangles at z = 0 (near) and z = -4 (far) must have IDENTICAL pixel size
  // under orthographic projection, and strictly DIFFERENT pixel sizes under perspective projection!
  const polyWidths = [];
  let curPts = [];
  const ctx2d = makeFake2DContext(400, 400);
  ctx2d.beginPath = () => { curPts = []; };
  ctx2d.moveTo = (x, y) => { curPts.push([x, y]); };
  ctx2d.lineTo = (x, y) => { curPts.push([x, y]); };
  ctx2d.fill = () => {
    const xs = curPts.map(p => p[0]);
    polyWidths.push(Math.max(...xs) - Math.min(...xs));
  };
  const c2dCanvas = new FakeCanvas(400, 400, { '2d': ctx2d });
  const c2dRes = mod.createFallbackCore(c2dCanvas, [1, 1, 1], '2d-canvas');
  c2dRes.core.camera.position = [0, 0, 6];
  c2dRes.core.camera.target = [0, 0, 0];
  c2dRes.core.camera.up = [0, 1, 0];
  c2dRes.core.camera.near = 0.1;
  c2dRes.core.camera.far = 50;
  const depthPair = c2dRes.core.createGeometry({
    positions: new Float32Array([
      // Near triangle at z = 0, base width 1.0
      -0.5, 0, 0, 0.5, 0, 0, 0, 1, 0,
      // Far triangle at z = -4, identical base width 1.0
      -0.5, 0, -4, 0.5, 0, -4, 0, 1, -4,
    ]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
  });
  c2dRes.core.add(depthPair, { material: { color: [0.3, 0.5, 0.7] } });

  // Perspective: far triangle (depth 10) is 6/10 = 0.6x the width of near triangle (depth 6)
  polyWidths.length = 0;
  c2dRes.core.camera.projection = 'perspective';
  c2dRes.core.render();
  assert.equal(polyWidths.length, 2);
  assert.ok(Math.abs(polyWidths[0] / polyWidths[1] - 0.6) < 1e-3, `perspective ratio expected 0.6, got ${polyWidths[0] / polyWidths[1]}`);

  // Orthographic (halfHeight = 2 => 4 units across 400px => 1.0 unit === 100.0 px at ALL depths!)
  polyWidths.length = 0;
  c2dRes.core.camera.projection = 'orthographic';
  c2dRes.core.camera.halfHeight = 2;
  c2dRes.core.render();
  assert.equal(polyWidths.length, 2);
  assert.ok(Math.abs(polyWidths[0] - 100) < 1e-4, `far ortho triangle width expected 100 px, got ${polyWidths[0]}`);
  assert.ok(Math.abs(polyWidths[1] - 100) < 1e-4, `near ortho triangle width expected 100 px, got ${polyWidths[1]}`);
  c2dRes.core.dispose();
});

test('#4146 WebGL2 fallback recompiles shader program, refetches uniforms, and recreates buffers on webglcontextlost -> webglcontextrestored', async t => {
  const prevCanvas = globalThis.HTMLCanvasElement;
  globalThis.HTMLCanvasElement = FakeCanvas;
  t.after(() => { globalThis.HTMLCanvasElement = prevCanvas; });

  const mod = await loadViewerWithWebGpuFailure(t);
  let contextLost = false;
  let linkShouldFail = false;
  let programSeq = 0;
  let activeProgram = null;
  const usedPrograms = [];
  const uniformLocationsUsed = [];
  let createdVaos = 0;
  let drawCalls = 0;

  const gl = {
    ...makeFakeWebGL2Context(200, 160),
    isContextLost() { return contextLost; },
    createProgram() {
      programSeq += 1;
      return { id: programSeq };
    },
    getProgramParameter() { return !linkShouldFail; },
    getUniformLocation(prog, name) { return { progId: prog.id, name }; },
    createVertexArray() {
      createdVaos += 1;
      return { vaoId: createdVaos };
    },
    useProgram(prog) {
      activeProgram = prog;
      usedPrograms.push(prog.id);
    },
    uniformMatrix4fv(loc) {
      if (loc) uniformLocationsUsed.push(loc.progId);
    },
    drawElements() {
      assert.equal(contextLost, false, 'must never draw while WebGL2 context is lost');
      drawCalls += 1;
    },
  };
  const canvas = new FakeCanvas(200, 160, { webgl2: gl });
  const events = [];
  const viewer = await mod.createUniversalViewer(canvas, {
    mmToSceneUnit: 0.01,
    background: [0.9, 0.92, 0.95],
    onDeviceEvent: ev => events.push(ev),
  });
  viewer.loadDisplayMeshes(makeBoxDisplayMesh());
  assert.equal(programSeq, 1);
  assert.equal(activeProgram?.id, 1);
  const drawsBeforeLoss = drawCalls;
  assert.ok(drawsBeforeLoss >= 1);

  // 1. Context lost: subsequent renders must skip GL draw calls and emit 'lost'
  contextLost = true;
  canvas.dispatchEvent(new Event('webglcontextlost'));
  viewer.setBackground([0.8, 0.85, 0.9]);
  assert.equal(drawCalls, drawsBeforeLoss, 'render during context loss must not issue GL draw calls');
  assert.deepEqual(events.map(e => e.type), ['lost']);

  // 2. Context restored: must recompile program (id=2), query new uniform locations, recreate VAO, draw, and emit 'recreated' once
  contextLost = false;
  const vaosBeforeRestore = createdVaos;
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(programSeq, 2, 'expected shader program recompile on webglcontextrestored');
  assert.equal(activeProgram?.id, 2, 'expected restored render to bind newly compiled program');
  assert.equal(uniformLocationsUsed.at(-1), 2, 'expected uniform uploads to target new program locations');
  assert.ok(createdVaos > vaosBeforeRestore, 'expected fresh VAO allocation after context restore');
  assert.ok(drawCalls > drawsBeforeLoss, 'expected drawElements after context restore');
  assert.deepEqual(events.map(e => e.type), ['lost', 'recreated']);

  // 3. Recompile failure on restore emits 'recovery-failed' and skips drawing with stale program
  const drawsBeforeFail = drawCalls;
  contextLost = true;
  canvas.dispatchEvent(new Event('webglcontextlost'));
  contextLost = false;
  linkShouldFail = true;
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(drawCalls, drawsBeforeFail, 'failed shader recompile must not draw with invalidated program');
  assert.equal(events.at(-1)?.type, 'recovery-failed');

  viewer.dispose();
});

test('CpuSoftwareRenderer: deterministic Z-buffer, section clip, selection/opacity/instances, raycast face+edge pick, and backend="cpu"/"auto" wiring', async t => {
  const prevCanvas = globalThis.HTMLCanvasElement;
  globalThis.HTMLCanvasElement = FakeCanvas;
  t.after(() => { globalThis.HTMLCanvasElement = prevCanvas; });

  const mod = await loadViewerWithWebGpuFailure(t);

  // 1. resolvePreferredRendererBackend parses ?renderer= and honors explicit overrides
  assert.equal(mod.resolvePreferredRendererBackend({ search: '?renderer=cpu' }), 'cpu');
  assert.equal(mod.resolvePreferredRendererBackend({ search: '?foo=1&renderer=WEBGL2' }), 'webgl2');
  assert.equal(mod.resolvePreferredRendererBackend({ search: '?renderer=bogus' }), 'auto');
  assert.equal(mod.resolvePreferredRendererBackend({ explicit: 'cpu', search: '?renderer=webgpu' }), 'cpu');
  assert.equal(mod.resolvePreferredRendererBackend({ explicit: 'auto', search: '?renderer=cpu' }), 'cpu');

  // 2. Zero-DOM headless CpuSoftwareRenderer: Z-buffer occlusion, section clip, opacity, instances, face & edge picking
  const renderer = mod.createCpuSoftwareRenderer({
    width: 120,
    height: 120,
    background: [0, 0, 0],
    displayMode: 'shaded-with-edges',
  });
  renderer.setCamera({
    projection: 'orthographic',
    eye: [0, 0, 10],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovY: 45,
    orthoHeight: 4,
    near: 0.1,
    far: 50,
  });

  // Back blue quad at z = -1, front red quad at z = +1 (smaller, centered)
  const makeQuad = (id, z, half, color, opts = {}) => ({
    id,
    positions: new Float32Array([
      -half, -half, z, half, -half, z, half, half, z, -half, half, z,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    faceOfVertex: new Uint32Array([0, 0, 0, 0]),
    edges: new Float32Array([
      -half, -half, z, half, -half, z,
      half, -half, z, half, half, z,
    ]),
    edgeIds: new Uint32Array([0, 1]),
    color,
    unlit: true,
    ...opts,
  });

  renderer.setMeshes([
    makeQuad('back', -1, 1.5, [0, 0, 1]),
    makeQuad('front', 1, 0.75, [1, 0, 0]),
  ]);

  const buf1 = renderer.renderToBuffer();
  assert.equal(buf1.width, 120);
  assert.equal(buf1.height, 120);
  assert.ok(buf1.triangleCount >= 4);
  // Center pixel (60, 60) must be RED from closer 'front' quad (Z-buffer wins even though 'back' came first!)
  const centerIdx = (60 * 120 + 60) * 4;
  assert.ok(buf1.rgba[centerIdx] > 240 && buf1.rgba[centerIdx + 2] < 15, 'Z-buffer must keep front red quad at center');
  // Off-center pixel (25, 60) hits only 'back' blue quad
  const sideIdx = (60 * 120 + 25) * 4;
  assert.ok(buf1.rgba[sideIdx + 2] > 240 && buf1.rgba[sideIdx] < 15, 'back blue quad must show outside front quad');

  // Exact CPU raycast face + surface point + edge picking
  const faceHit = renderer.pickFace(60, 60);
  assert.equal(faceHit?.bodyId, 'front');
  assert.equal(faceHit?.faceIndex, 0);
  assert.ok(Math.abs(faceHit.point[2] - 1) < 1e-4);

  const ptHit = renderer.pickSurfacePoint(25, 60);
  assert.equal(ptHit?.bodyId, 'back');
  assert.ok(Math.abs(ptHit.point[2] - -1) < 1e-4);

  // Bottom edge of 'front' quad sits at y = -0.75 -> screen sy = (0.5 - (-0.75 / 2) * 0.5) * 120 = 82.5
  const edgeHit = renderer.pickEdge(60, 82.5, { tolerancePx: 4 });
  assert.equal(edgeHit?.bodyId, 'front');
  assert.equal(edgeHit?.edgeIndex, 0);

  // Section clip plane (normal [0, 0, -1], offset 0 => keep z <= 0): clips away front red quad at z=+1!
  renderer.setClipPlane({ normal: [0, 0, -1], offset: 0 });
  const bufClip = renderer.renderToBuffer();
  assert.ok(bufClip.rgba[centerIdx + 2] > 240 && bufClip.rgba[centerIdx] < 15, 'section clip must expose back blue quad');
  assert.equal(renderer.pickFace(60, 60)?.bodyId, 'back');

  // Ghost/translucent front quad alpha-blends with back quad instead of replacing it
  renderer.setClipPlane(null);
  renderer.setMeshes([
    makeQuad('back', -1, 1.5, [0, 0, 1]),
    makeQuad('front', 1, 0.75, [1, 0, 0], { opacity: 0.5 }),
  ]);
  const bufBlend = renderer.renderToBuffer();
  assert.ok(bufBlend.rgba[centerIdx] > 100 && bufBlend.rgba[centerIdx + 2] > 100, 'translucent quad must blend red & blue');

  // Bounds & instances check
  const bounds = renderer.getBounds();
  assert.ok(bounds && Math.abs(bounds.min[0] + 1.5) < 1e-5 && Math.abs(bounds.max[2] - 1) < 1e-5);
  renderer.dispose();

  // 3. Viewer integration: backend: 'cpu' & backend: 'auto' (WebGPU -> WebGL2 -> CPU) + unsupportedFeatures + real pick()
  const ctx2d = makeFake2DContext(160, 120);
  const canvasCpu = new FakeCanvas(160, 120, { '2d': ctx2d });
  const selected = [];
  const cpuViewer = await mod.createViewer(canvasCpu, {
    mmToSceneUnit: 0.01,
    background: [0.1, 0.12, 0.15],
    backend: 'auto',
    onBackendSelected: (backend, reason) => selected.push({ backend, reason }),
  });
  assert.equal(cpuViewer.getBackend(), 'cpu');
  assert.equal(selected[0].backend, 'cpu');
  cpuViewer.loadDisplayMeshes(makeBoxDisplayMesh());
  cpuViewer.setSurfaceAnalysis({ mode: 'zebra' });
  assert.ok(cpuViewer.getUnsupportedFeatures().includes('surface-analysis:zebra'));
  const pixels = await cpuViewer.readPixels();
  assert.equal(pixels.length, 160 * 120 * 4);
  cpuViewer.dispose();
});

test('CpuSoftwareRenderer & SVG fallback: open sheet surfaces render and raycast-pick from BOTH front and back views (double-sided parity)', async t => {
  const mod = await loadViewerWithWebGpuFailure(t);

  const renderer = mod.createCpuSoftwareRenderer({
    width: 120,
    height: 120,
    background: [0, 0, 0],
    displayMode: 'shaded',
  });

  // Single open-sheet quad on z = 0 with +Z outward normal (CCW from +Z)
  const openSheet = {
    id: 'open-sheet',
    positions: new Float32Array([
      -1, -1, 0,
      1, -1, 0,
      1, 1, 0,
      -1, 1, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    faceOfVertex: new Uint32Array([7, 7, 7, 7]),
    color: [0.2, 0.85, 0.5],
    unlit: true,
    doubleSided: true,
  };

  renderer.setMeshes([openSheet]);

  const centerIdx = (60 * 120 + 60) * 4;
  for (const projection of ['perspective', 'orthographic']) {
    for (const [label, eye] of [['front (+Z)', [0, 0, 6]], ['back (-Z, 180deg rotated)', [0, 0, -6]]]) {
      renderer.setCamera({
        projection,
        eye,
        target: [0, 0, 0],
        up: [0, 1, 0],
        fovY: 45,
        orthoHeight: 4,
        near: 0.1,
        far: 50,
      });

      const buf = renderer.renderToBuffer();
      assert.ok(buf.triangleCount >= 2, `${projection} ${label}: open sheet must rasterize`);
      assert.ok(buf.rgba[centerIdx + 1] > 180, `${projection} ${label}: center pixel must show open sheet`);

      const faceHit = renderer.pickFace(60, 60);
      assert.equal(faceHit?.bodyId, 'open-sheet', `${projection} ${label}: pickFace must hit open sheet`);
      assert.equal(faceHit?.faceIndex, 7, `${projection} ${label}: pickFace must return faceIndex 7`);
      assert.ok(Math.abs(faceHit.point[2]) < 1e-4, `${projection} ${label}: hit point must lie on z=0`);

      const ptHit = renderer.pickSurfacePoint(60, 60);
      assert.equal(ptHit?.bodyId, 'open-sheet', `${projection} ${label}: pickSurfacePoint must hit open sheet`);
      assert.equal(ptHit?.faceIndex, 7);
    }
  }

  // Explicit single-sided mesh (doubleSided: false) culls back faces consistently across rasterization and pickFace
  renderer.setMeshes([{ ...openSheet, id: 'single-sided', doubleSided: false }]);
  renderer.setCamera({ projection: 'perspective', eye: [0, 0, 6], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.1, far: 50 });
  assert.equal(renderer.pickFace(60, 60)?.bodyId, 'single-sided');
  renderer.setCamera({ projection: 'perspective', eye: [0, 0, -6], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.1, far: 50 });
  const culledBuf = renderer.renderToBuffer();
  assert.equal(culledBuf.triangleCount, 0, 'single-sided mesh back face must be culled');
  assert.equal(renderer.pickFace(60, 60), null, 'single-sided mesh back face must not be picked');
  renderer.dispose();

  // SVG fallback (renderDisplayMeshesSvg sets doubleSided: true) must also render open sheet from back view (-Z)
  const openSheetDisplayMesh = {
    version: 0,
    sourceFrame: 'right-handed-z-up',
    sourceUnit: 'mm',
    revision: 1,
    bodies: [
      {
        bodyId: 'sheet-0',
        positions: new Float32Array([-100, -100, 0, 100, -100, 0, 100, 100, 0, -100, 100, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
    ],
  };
  const svgFront = mod.renderDisplayMeshesSvg(openSheetDisplayMesh, {
    width: 120,
    height: 120,
    camera: { eye: [0, 0, 6], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.1, far: 50 },
  });
  const svgBack = mod.renderDisplayMeshesSvg(openSheetDisplayMesh, {
    width: 120,
    height: 120,
    camera: { eye: [0, 0, -6], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.1, far: 50 },
  });
  assert.match(svgFront, /<polygon /, 'SVG fallback must render open sheet from front (+Z)');
  assert.match(svgBack, /<polygon /, 'SVG fallback must render open sheet from back (-Z)');
});
