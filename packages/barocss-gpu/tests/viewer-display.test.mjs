// Focused source regression; no package build, browser or GPU.
// node --test --test-concurrency=1 packages/barocss-gpu/tests/viewer-display.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const temp = await mkdtemp(join(tmpdir(), 'viewer-display-'));
let Viewer, Mesh, Geometry, Camera, prepareGeometry, prepareScalars, identity, packFrame, packOutput, productGroundShadow, renderStyleOf, surfaceAnalysisOf, MAX_SHADOWS, SURFACE_FINISHES, PROCEDURAL_SURFACE_FINISHES, isFocusEnabled, isApertureFocusEnabled, materialLayerWGSL, outputWGSL, ViewerError;
try {
  const outfile = join(temp, 'source.mjs');
  await build({ stdin: { contents: "export {Viewer,Mesh,Geometry} from './viewer.ts'; export {Camera} from './camera.ts'; export {prepareGeometry,prepareScalars} from './geometry.ts'; export {identity} from './math.ts'; export {packFrame,packOutput} from './lights.ts'; export {productGroundShadow} from './product-ground.ts'; export {renderStyleOf,surfaceAnalysisOf} from './viewer-types.ts'; export {MAX_SHADOWS,outputWGSL} from './shaders.ts'; export {materialLayerWGSL} from './shaders/material-layer.ts'; export {SURFACE_FINISHES,PROCEDURAL_SURFACE_FINISHES} from './scene.ts'; export {isFocusEnabled,isApertureFocusEnabled} from './viewer-post.ts'; export {ViewerError} from './viewer-error.ts';", resolveDir: fileURLToPath(new URL('../src/viewer/', import.meta.url)), loader: 'ts' }, outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
  ({ Viewer, Mesh, Geometry, Camera, prepareGeometry, prepareScalars, identity, packFrame, packOutput, productGroundShadow, renderStyleOf, surfaceAnalysisOf, MAX_SHADOWS, SURFACE_FINISHES, PROCEDURAL_SURFACE_FINISHES, isFocusEnabled, isApertureFocusEnabled, materialLayerWGSL, outputWGSL, ViewerError } = await import(pathToFileURL(outfile).href));
} finally { await rm(temp, { recursive: true, force: true }); }
const owner = () => Object.assign(Object.create(Viewer.prototype), { camera: new Camera(), alive() {}, requestRender() {}, sceneMoved() {} });
const line = material => new Mesh(new Geometry(prepareGeometry({ positions: [-1, 0, 0, 1, 0, 0], topology: 'lines', edges: [41] }), owner()), owner(), 1, { material });

for (const dpr of [1, 2]) test(`hidden dash has its own CSS-pixel packing at DPR ${dpr}; omitted style follows visible dash`, () => {
  const mesh = line({ lineDash: null, lineHidden: 0.55, lineHiddenDash: [6, 4] });
  const f = new Float32Array(64); mesh.pack(f, 0, dpr);
  assert.deepEqual([...f.slice(37, 39)], [0, 0]);
  assert.deepEqual([...f.slice(48, 50)], [6 * dpr, 4 * dpr]);
  const legacy = line({ lineDash: [3, 2], lineHidden: 0.5 });
  legacy.pack(f, 0, dpr);
  assert.deepEqual([...f.slice(48, 50)], [3 * dpr, 2 * dpr]);
  legacy.material = { lineDash: [5, 1] }; legacy.pack(f, 0, dpr);
  assert.deepEqual([...f.slice(48, 50)], [5 * dpr, dpr]);
  legacy.material = { lineHiddenDash: null }; legacy.pack(f, 0, dpr);
  assert.deepEqual([...f.slice(48, 50)], [0, 0]);
});

test('G15a: a surface finish, clear coat and oil film packed after the hatch; none, or on lines, zeros', () => {
  const tri = material => new Mesh(new Geometry(prepareGeometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }), owner()), owner(), 2, { material });
  const f = new Float32Array(64);
  const m = tri({ finish: { kind: 'turned', scale: 0.4, strength: 2, axis: [0, 0, 3], origin: [1, 2, 3] }, clearcoat: 0.5, film: 0.25 });
  m.pack(f, 0, 1);
  assert.deepEqual([...f.slice(52, 64)], [4, Math.fround(0.4), 1, 0.5, 0, 0, 1, Math.fround(0.04), 1, 2, 3, 0.25]);
  m.material = { finish: { kind: 'brushed' } }; m.pack(f, 0, 1);
  assert.deepEqual([...f.slice(52, 60)], [5, 1, 0.5, 0.5, 0, 0, 1, Math.fround(0.04)], 'defaults: scale 1, strength 0.5, Z');
  m.material = { finish: { kind: 'lacquer' }, clearcoat: 0, film: 0 }; m.pack(f, 0, 1);
  assert.deepEqual([...f.slice(52, 64)], new Array(12).fill(0), 'an unknown kind and no coat: nothing');
  m.material = { finish: null, clearcoat: 1 }; m.pack(f, 0, 1);
  assert.equal(f[52], 0); assert.equal(f[55], 1);
  const l = line({ finish: { kind: 'cast' } }); l.pack(f, 0, 1);
  assert.deepEqual([...f.slice(52, 64)], new Array(12).fill(0), 'lines: no finish');
});

test('depth-only surface and cap pipelines retain depth with colour writes disabled; pick pipelines stay unchanged', async () => {
  const descriptions = new Map();
  const device = {
    createShaderModule: desc => ({ ...desc, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: desc => desc, createPipelineLayout: desc => desc,
    createRenderPipelineAsync: async desc => { descriptions.set(desc.label, desc); return desc; },
    pushErrorScope() {}, popErrorScope: async () => null,
  };
  const viewer = Object.assign(owner(), { device, options: { antialias: false }, format: 'bgra8unorm', pipelines: new Map() });
  await viewer.createPipelines();
  for (const key of ['depthOnly', 'depthOnly2', 'depthCap']) {
    const p = descriptions.get(`viewer ${key}`);
    assert.equal(p.fragment.targets[0].writeMask, 0);
    assert.equal(p.depthStencil.depthWriteEnabled, true);
    assert.equal(p.depthStencil.depthCompare, 'greater-equal');
    assert.equal(p.layout.bindGroupLayouts.length, 3, 'surface draws bind the material group');
  }
  for (const key of ['lit', 'litCap', 'pick', 'capPick']) assert.equal(descriptions.get(`viewer ${key}`).fragment.targets[0].writeMask, undefined);
  const g = new Geometry(prepareGeometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }), viewer);
  const mesh = new Mesh(g, viewer, 9, { material: { opacity: 0.35, colorWrite: false } });
  assert.equal(mesh.transparent, false, 'line-only colour suppression retains an occluding depth pass');
  assert.equal(viewer.pipelineKey(mesh, false), 'depthOnly');
  assert.equal(viewer.pipelineKey(mesh, true), 'pick');
  mesh.material = { colorWrite: true }; assert.equal(mesh.transparent, true);
  assert.equal(viewer.pipelineKey(mesh, false), 'litT');
});

test('wireframe all-depth lines can explicitly retain ordinary depth-aware edge picking', () => {
  const viewer = Object.assign(owner(), { canvas: { width: 100, height: 100, clientWidth: 100, clientHeight: 100 }, camera: new Camera({ position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0] }), clip: null, accelerate: false, clipCamera() {}, hidden: () => true });
  const mesh = line({ lineOver: true }); viewer.meshes = [mesh];
  assert.equal(viewer.pickLine(50, 50)?.edge, 41, 'legacy overlaid line behavior');
  assert.equal(viewer.pickLine(50, 50, 6, { throughSurfaces: false })?.edge, 41, 'legacy false does not change overlay semantics');
  assert.equal(viewer.pickLine(50, 50, 6, { throughSurfaces: false, respectSurfaceDepth: true }), null, 'modelling wireframe must not select occluded native edges');
  assert.equal(viewer.pickLine(50, 50, 6, { throughSurfaces: true })?.edge, 41);
});

const cube = () => {
  const positions = [], indices = [];
  for (const [axis, sign] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3, base = positions.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const p = [0, 0, 0]; p[axis] = sign; p[u] = a; p[v] = b * sign; positions.push(...p); }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const data = prepareGeometry({ positions, indices, faces: Array.from({ length: 12 }, (_, i) => 100 + i) });
  data.scalars = prepareScalars(data, Array(data.vertexCount).fill(7), 'vertex');
  return data;
};
for (const mode of ['shaded-with-edges', 'hidden-lines-removed', 'hidden-lines-dashed', 'wireframe', 'x-ray']) {
  for (const cap of [false, true]) for (const instanced of [false, true]) test(`${mode} preserves G20 quarter ${cap ? 'cap' : 'front'} ${instanced ? 'instance 1' : 'mesh'} metadata and restores default`, async () => {
    const origin = cap ? [-0.5, -2, 0] : [-6, 1.65, 0], direction = cap ? [0, 1, 0] : [1, -0.3, 0];
    const point = cap ? [-0.5, 0, 0] : [-1, 0.15, 0];
    const planes = [{ normal: [1, 0, 0], offset: 0 }, { normal: [0, 1, 0], offset: 0 }], clip = { ...planes[0], planes, cutout: true };
    const camera = new Camera({ position: origin, target: origin.map((x, i) => x + direction[i]), up: [0, 0, 1], projection: 'orthographic' });
    camera.clip({ min: [-20, -20, -20], max: [20, 20, 20] }); camera.ray = () => ({ origin, direction });
    const vp = camera.viewProjection(1), clipZ = p => { const c = [0, 1, 2, 3].map(r => vp[r] * p[0] + vp[4 + r] * p[1] + vp[8 + r] * p[2] + vp[12 + r]); return c[2] / c[3]; };
    const depth = Math.fround(clipZ(point));
    const viewer = Object.assign(owner(), { canvas: { width: 1, height: 1, clientWidth: 1, clientHeight: 1 }, camera, clip, orderIndependent: true, accelerate: false, clipCamera() {} });
    const mesh = new Mesh(new Geometry(cube(), viewer), viewer, 17, { material: { opacity: mode === 'x-ray' ? 0.25 : 1, colorWrite: !mode.startsWith('hidden-') && mode !== 'wireframe' }, cap: true, clipped: true });
    if (instanced) { const moved = identity(); moved[12] = 30; mesh.setInstances({ transforms: [...moved, ...identity()] }); }
    mesh.pickTransparent = false; viewer.meshes = [mesh];
    assert.deepEqual(viewer.raycast(0.5, 0.5)?.cap, cap, 'synchronous face/cap picking');
    const pass = { setScissorRect() {}, setBindGroup() {}, end() {} };
    const read = { async mapAsync() {}, unmap() {}, getMappedRange(offset) { return offset === 256 ? Float32Array.of(depth).buffer : Uint32Array.of(offset === 512 ? (instanced ? 1 : 0) : mesh.id).buffer; } };
    Object.assign(viewer, { device: { queue: { submit() {} }, createCommandEncoder: () => ({ beginRenderPass: () => pass, copyTextureToBuffer() {}, finish() {} }) }, prepareCamera: () => vp,
      visibleMeshes: () => ({ opaque: mesh.transparent ? [] : [mesh], transparent: mesh.transparent ? [mesh] : [] }), writeUniforms() {}, drawCapFront() {}, drawMesh() {}, drawCaps() {}, ensurePickTargets: () => ({ views: {}, read }) });
    const hit = await viewer.pickNow(0, 0);
    assert.equal(hit.mesh, mesh); assert.equal(hit.cap, cap); assert.equal(hit.depth, depth);
    assert.equal(hit.triangle, cap ? null : 2); assert.equal(hit.face, cap ? null : 102);
    assert.equal(hit.capPlane, cap ? 1 : undefined); assert.equal(hit.scalar, cap ? undefined : 7);
    assert.equal(hit.instance, instanced ? 1 : null);
    assert.equal(viewer.clip, clip); assert.deepEqual(mesh.transform, identity());
    // Negative controls: display-only fades never override hidden/nonpickable authority.
    mesh.pickable = false; assert.equal(viewer.raycast(0.5, 0.5), null);
    mesh.pickable = true; mesh.visible = false; assert.equal(viewer.raycast(0.5, 0.5), null); mesh.visible = true;
    if (mode === 'x-ray' && cap) {
      mesh.pickTransparent = null; assert.equal(viewer.capHit(origin, direction), null, 'without the original-opacity override the cap would be unpickable');
    }
    mesh.material = { opacity: 1, colorWrite: true }; mesh.pickTransparent = null;
    const restored = await viewer.pickNow(0, 0);
    for (const key of ['mesh', 'triangle', 'face', 'scalar', 'instance', 'cap', 'capPlane', 'depth']) assert.equal(restored[key], hit[key], `default restores ${key}`);
  });
}

test('x-ray cap pick pass draws the visually transparent mesh when its original picking opacity is opaque', () => {
  const viewer = Object.assign(owner(), { clip: {}, orderIndependent: true, pipelines: new Map([['capPick', 'pick-pipeline'], ['depthCap', 'depth-pipeline']]), objectGroup: {} });
  const mesh = new Mesh(new Geometry(prepareGeometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }), viewer), viewer, 3, { material: { opacity: 0.25 }, cap: true, clipped: true });
  mesh.pickTransparent = false;
  const drawn = []; viewer.drawTriangles = (_p, m) => drawn.push(m);
  const pass = { setPipeline() {}, setBindGroup() {} };
  assert.equal(viewer.drawCaps(pass, [mesh], {}, 'capPick'), 1);
  assert.equal(drawn[0], mesh);
  mesh.pickTransparent = true; assert.equal(viewer.drawCaps(pass, [mesh], {}, 'capPick'), 0);
});

test('renderStyle packs bit 16 in shadowActive.z and contactK.z without perturbing cad default or surfaceAnalysis', () => {
  const cam = new Camera({ position: [0, -10, 4], target: [0, 0, 0], up: [0, 0, 1] });
  const vp = cam.viewProjection(1);
  const shadowActiveZ = 276 + MAX_SHADOWS * 20 + 2;
  const cadFrame = new Uint32Array(packFrame(vp, cam, [], {}).buffer);
  assert.equal(cadFrame[shadowActiveZ], 0, 'cad default leaves shadowActive.z zero');
  const cadOut = new Float32Array(packOutput({}));
  assert.equal(cadOut[36 + 54], 0, 'cad default leaves contactK.z zero');

  const productFrame = new Uint32Array(packFrame(vp, cam, [], { renderStyle: 'product' }).buffer);
  assert.equal(productFrame[shadowActiveZ], 1 << 16, 'product mode sets bit 16 in shadowActive.z');
  const zebraProductFrame = new Uint32Array(packFrame(vp, cam, [], { renderStyle: 'product' }, null, undefined, null, null, null, undefined, surfaceAnalysisOf({ mode: 'zebra', axis: 'vertical' })).buffer);
  assert.equal(zebraProductFrame[shadowActiveZ] & 0xffff, 1 | (1 << 8), 'surfaceAnalysis bits stay intact');
  assert.equal((zebraProductFrame[shadowActiveZ] >>> 16) & 1, 1, 'renderStyle bit coexists with surfaceAnalysis');

  const productOut = new Float32Array(packOutput({ renderStyle: 'product' }));
  assert.equal(productOut[36 + 54], 1, 'product mode sets contactK.z=1 even without contact shadows');

  assert.equal(renderStyleOf(undefined), 'cad');
  assert.equal(renderStyleOf('cad'), 'cad');
  assert.equal(renderStyleOf('product'), 'product');
  assert.throws(() => renderStyleOf('clay'), /Unsupported renderStyle/);

  const spec = productGroundShadow({ min: [-50, -30, 0], max: [50, 30, 40] });
  assert.equal(spec.options.bounded, false);
  assert.equal(spec.options.castShadow, false);
  assert.equal(spec.options.pickable, false);
  assert.equal(spec.options.clipped, false);
  assert.equal(spec.options.material.shadowOnly, true);
  assert.ok(spec.z < 0, 'shadow catcher sits just below bounds.min.z to avoid z-fighting');
  assert.deepEqual([...spec.geometry.uvs], [0, 0, 1, 0, 1, 1, 0, 1]);

  // Degenerate zero-size point bounds remain valid (positive clamped span).
  const ptSpec = productGroundShadow({ min: [5, 5, 5], max: [5, 5, 5] });
  assert.ok(Number.isFinite(ptSpec.z) && ptSpec.z < 5 && ptSpec.radius > 0);
  // Boundary options: opacity 0 and 1, offsetFactor 0.
  assert.equal(productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { opacity: 0, offsetFactor: 0 }).z, 0);
  assert.equal(productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { opacity: 1 }).options.material.opacity, 1);
  // Reject non-finite, empty, inverted bounds and out-of-domain options.
  assert.throws(() => productGroundShadow(null), /requires finite 3D bounds/);
  assert.throws(() => productGroundShadow({ min: [0, 0], max: [1, 1, 1] }), /requires finite 3D bounds/);
  assert.throws(() => productGroundShadow({ min: [NaN, 0, 0], max: [1, 1, 1] }), /bounds must be finite/);
  assert.throws(() => productGroundShadow({ min: [0, -Infinity, 0], max: [1, 1, 1] }), /bounds must be finite/);
  assert.throws(() => productGroundShadow({ min: [2, 0, 0], max: [1, 1, 1] }), /inverted on axis 0/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 5], max: [1, 1, 4] }), /inverted on axis 2/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { radiusScale: 0 }), /radiusScale/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { radiusScale: -2 }), /radiusScale/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { radiusScale: Infinity }), /radiusScale/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { offsetFactor: -0.01 }), /offsetFactor/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { offsetFactor: NaN }), /offsetFactor/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { opacity: -0.1 }), /opacity/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { opacity: 1.1 }), /opacity/);
  assert.throws(() => productGroundShadow({ min: [0, 0, 0], max: [1, 1, 1] }, { opacity: NaN }), /opacity/);
});

test('triplanar procedural surfaceFinish encodes carbon_weave, brushed_metal, cast_grain, knurled, leather_grain, bead_blasted, straight_knurl, wire_mesh and none cleanly', () => {
  const tri = material => new Mesh(new Geometry(prepareGeometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }), owner()), owner(), 3, { material });
  const f = new Float32Array(64);
  const cases = [
    ['carbon_weave', 8, 2.0, 0.85],
    ['brushed_metal', 9, 0.32, 0.72],
    ['cast_grain', 10, 0.9, 0.68],
    ['knurled', 6, 1.7, 0.85],
    ['leather_grain', 11, 0.54, 0.52],
    ['bead_blasted', 12, 0.22, 0.42],
    ['straight_knurl', 13, 0.95, 0.78],
    ['wire_mesh', 14, 1.0, 0.78],
  ];
  assert.equal(SURFACE_FINISHES.indexOf('leather_grain') + 1, 11);
  assert.equal(SURFACE_FINISHES.indexOf('bead_blasted') + 1, 12);
  assert.equal(SURFACE_FINISHES.indexOf('straight_knurl') + 1, 13);
  assert.equal(SURFACE_FINISHES.indexOf('wire_mesh') + 1, 14);
  assert.ok(PROCEDURAL_SURFACE_FINISHES.includes('leather_grain'));
  assert.ok(PROCEDURAL_SURFACE_FINISHES.includes('bead_blasted'));
  assert.ok(PROCEDURAL_SURFACE_FINISHES.includes('straight_knurl'));
  assert.ok(PROCEDURAL_SURFACE_FINISHES.includes('wire_mesh'));
  for (const [name, expectedKind, expectedScale, expectedStrength] of cases) {
    const m = tri({ surfaceFinish: name, clearcoat: 0.65 });
    m.pack(f, 0, 1);
    assert.equal(f[52], expectedKind, `${name} shader finish id`);
    assert.equal(f[53], Math.fround(expectedScale), `${name} default scale`);
    assert.equal(f[54], Math.fround(expectedStrength), `${name} default strength`);
    assert.equal(f[55], Math.fround(0.65), `${name} clearcoat preserved`);
  }
  const m = tri({ surfaceFinish: 'carbon_weave' });
  m.material = { surfaceFinish: 'brushed_metal' };
  m.pack(f, 0, 1);
  assert.equal(f[52], 9, 'updating surfaceFinish overrides previous resolved finish');
  m.material = { surfaceFinish: 'none' };
  m.pack(f, 0, 1);
  assert.equal(f[52], 0, 'surfaceFinish none clears finish slot');
  m.material = { finish: { kind: 'carbon_weave', scale: 14, strength: 0.85 } };
  m.pack(f, 0, 1);
  assert.equal(f[52], 8, 'explicit carbon_weave finish object keeps shader id');
  assert.equal(f[53], Math.fround(14), 'explicit carbon_weave scale overrides default');
  assert.equal(f[54], Math.fround(0.85), 'explicit carbon_weave strength overrides default');
  m.material = { finish: { kind: 'leather_grain', scale: 3.2, strength: 0.9 } };
  m.pack(f, 0, 1);
  assert.equal(f[52], 11, 'explicit leather_grain finish object keeps shader id 11');
  assert.equal(f[53], Math.fround(3.2), 'explicit leather_grain scale overrides default');
  assert.equal(f[54], Math.fround(0.9), 'explicit leather_grain strength overrides default');
  m.material = { finish: { kind: 'bead_blasted', scale: 0.3, strength: 0.5 } };
  m.pack(f, 0, 1);
  assert.equal(f[52], 12, 'explicit bead_blasted finish object keeps shader id 12');
  assert.equal(f[53], Math.fround(0.3));
  assert.equal(f[54], Math.fround(0.5));
  m.material = { finish: { kind: 'straight_knurl', scale: 0.65, strength: 0.82, axis: [1, 0, 0] } };
  m.pack(f, 0, 1);
  assert.equal(f[52], 13, 'explicit straight_knurl finish object keeps shader id 13');
  assert.equal(f[53], Math.fround(0.65));
  assert.equal(f[54], Math.fround(0.82));
  assert.equal(f[56], 1);
  assert.equal(f[57], 0);
  assert.equal(f[58], 0);
  m.material = { finish: { kind: 'wire_mesh', scale: 1.2, strength: 0.82 } };
  m.pack(f, 0, 1);
  assert.equal(f[52], 14, 'explicit wire_mesh finish object keeps shader id 14');
  assert.equal(f[53], Math.fround(1.2));
  assert.equal(f[54], Math.fround(0.82));
  assert.throws(() => tri({ surfaceFinish: 'invalid_weave' }), /Unsupported surfaceFinish/);
  assert.match(materialLayerWGSL, /fn triplanarWireMesh/);
  assert.match(materialLayerWGSL, /case 14u:/);
  assert.match(materialLayerWGSL, /fn triplanarLeather/);
  assert.match(materialLayerWGSL, /case 11u:/);
  assert.match(materialLayerWGSL, /mix\(0\.93, 1\.03,/);
  assert.match(materialLayerWGSL, /fn triplanarBeadBlasted/);
  assert.match(materialLayerWGSL, /case 12u:/);
  assert.match(materialLayerWGSL, /fn straightKnurlEval/);
  assert.match(materialLayerWGSL, /case 13u:/);
  assert.doesNotMatch(materialLayerWGSL, /pow\(abs\(nl\), vec3f\(6\.0\)\)/);
});

test('aperture depthOfField packs bokeh uniforms, preserves disabled bytes, skips half-res focusPass, and rejects invalid inputs', () => {
  const id = identity();
  const frame = { inverseProjection: id, pixelRatio: 2 };
  const base = packOutput({});
  for (const cfg of [false, { focusDistance: 80, aperture: 0 }, { focusDistance: 80, aperture: 10, maxBlurPx: 0 }]) {
    assert.deepEqual(packOutput({ depthOfField: cfg }, [], 2, null, null, null, null, null, frame), base);
    assert.equal(isApertureFocusEnabled({ depthOfField: cfg }), false);
    assert.equal(isFocusEnabled({ depthOfField: cfg }), false);
  }
  const def = new Float32Array(packOutput({ depthOfField: { focusDistance: 80, aperture: 10 } }, [], 2, null, null, null, null, null, frame));
  assert.deepEqual([...def.slice(-4)], [80, 0, 10, 12]);
  assert.deepEqual([...def.slice(44, 60)], [...id], 'aperture DoF populates invProj even without AO');
  assert.equal(isApertureFocusEnabled({ depthOfField: { focusDistance: 80, aperture: 10 } }), true);
  assert.equal(isFocusEnabled({ depthOfField: { focusDistance: 80, aperture: 10 } }), false, 'aperture bokeh runs in output.ts without half-res focusPass');
  const clamped = new Float32Array(packOutput({ depthOfField: { focusDistance: 50, aperture: 14, maxBlurPx: 48 } }, [], 2, null, null, null, null, null, frame));
  assert.deepEqual([...clamped.slice(-4)], [50, 0, 14, 24], 'maxBlurPx clamps to [0..24]');
  // Legacy { focus, blur } continues to route through half-res focusPass.
  assert.equal(isFocusEnabled({ depthOfField: { focus: 30, blur: 8 } }), true);
  assert.equal(isApertureFocusEnabled({ depthOfField: { focus: 30, blur: 8 } }), false);
  for (const bad of [
    { focusDistance: 0, aperture: 8 },
    { focusDistance: -10, aperture: 8 },
    { focusDistance: NaN, aperture: 8 },
    { focusDistance: Infinity, aperture: 8 },
    { focusDistance: 80, aperture: -1 },
    { focusDistance: 80, aperture: NaN },
    { focusDistance: 80, aperture: Infinity },
    { focusDistance: 80, aperture: 8, maxBlurPx: -0.5 },
    { focusDistance: 80, aperture: 8, maxBlurPx: NaN },
    { focusDistance: 80, aperture: 8, maxBlurPx: Infinity },
    { focus: 120, focusDistance: 200, aperture: 0.5 },
    { blur: 4, focusDistance: 200, aperture: 0.5 },
    { focus: 120, focusDistance: 200, aperture: 0 },
  ]) {
    assert.throws(() => packOutput({ depthOfField: bad }, [], 1, null, null, null, null, null, frame), e => e instanceof ViewerError && e.code === 'MATERIAL_INVALID');
    assert.throws(() => packOutput({ depthOfField: bad }), e => e instanceof ViewerError && e.code === 'MATERIAL_INVALID');
  }
  for (const msaa of [false, true]) {
    const wgsl = outputWGSL(msaa);
    assert.match(wgsl, /else if \(output\.focus\.z > 0\.0\)/);
    assert.match(wgsl, /for \(var i = 0; i < 12; i\+\+\)/);
  }
});
