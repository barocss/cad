import type { Camera } from './camera.js';
import { BufferUsage, TextureUsage, type BindGroup, type Buffer, type Device, type Pipeline, type RenderPass, type Texture } from './gpu.js';
import { resolveApertureDepthOfField, type Environment } from './lights.js';
import { invert } from './math.js';
import { BLOOM_LEVELS, bloomWGSL, depthOfFieldWGSL } from './shaders.js';
import { SCENE_FORMAT, type View, type ViewerBloomChain, type ViewerFocusPass, type ViewerTargets } from './viewer-types.js';

export type MakeOutputGroupFn = (scene: Texture, mask: Texture, depth: Texture, bloom: Texture, focus?: Texture) => BindGroup;

export function isFocusEnabled(environment: Environment): boolean {
  const f = environment.depthOfField;
  return !!f && 'focus' in f && Number.isFinite(f.focus) && f.focus > 0 && Number.isFinite(f.blur ?? 8) && (f.blur ?? 8) > 0;
}

export function isApertureFocusEnabled(environment: Environment): boolean {
  return resolveApertureDepthOfField(environment.depthOfField) !== null;
}

export function getBloomPipeline(device: Device, bloomPipelines: Map<string, Pipeline>, entry: string): Pipeline {
  let p = bloomPipelines.get(entry);
  if (!p) {
    const module = device.createShaderModule({ code: bloomWGSL, label: 'viewer bloom' });
    const add = entry === 'fsUp' ? { blend: { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } } } : {};
    p = (device as unknown as { createRenderPipeline(d: object): Pipeline }).createRenderPipeline({
      label: `viewer bloom ${entry}`, layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: entry, targets: [{ format: SCENE_FORMAT, ...add }] }, primitive: { topology: 'triangle-list' },
    });
    bloomPipelines.set(entry, p);
  }
  return p;
}

function makeBloomGroup(
  device: Device,
  bloomPipelines: Map<string, Pipeline>,
  rampSampler: object,
  entry: string,
  src: View,
  params: Buffer[],
  width: number,
  height: number,
): BindGroup {
  const buffer = device.createBuffer({ size: 16, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer bloom parameters' });
  params.push(buffer);
  device.queue.writeBuffer(buffer, 0, new Float32Array([1 / width, 1 / height, 0, 0]));
  return device.createBindGroup({
    layout: getBloomPipeline(device, bloomPipelines, entry).getBindGroupLayout(0),
    entries: [{ binding: 0, resource: src }, { binding: 1, resource: rampSampler }, { binding: 2, resource: { buffer } }],
  });
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Best-effort cleanup so one throwing destroy cannot leak sibling GPU resources or mask the original error.
  }
}

export function releaseBloomChain(chain: ViewerBloomChain | null): null {
  if (!chain) return null;
  for (const l of chain.levels) safeDestroy(l);
  for (const p of chain.params) safeDestroy(p);
  return null;
}

/** G15d.2: the bloom chain for these targets — levels from half their size down (BLOOM_LEVELS, at least 2 px); made
 *  again for new targets (a resize), so its first pass never reads a destroyed scene. */
export function ensureBloomChain(
  device: Device,
  bloomPipelines: Map<string, Pipeline>,
  rampSampler: object,
  t: ViewerTargets,
  existing: ViewerBloomChain | null,
  makeOutputGroup: MakeOutputGroupFn,
): ViewerBloomChain {
  if (existing && existing.targets === t) return existing;
  const levels: Texture[] = [], views: View[] = [], params: Buffer[] = [];
  let next: ViewerBloomChain;
  try {
    for (let i = 0, w = Math.max(2, t.width >> 1), h = Math.max(2, t.height >> 1); i < BLOOM_LEVELS && w >= 2 && h >= 2; i++, w >>= 1, h >>= 1) {
      const level = device.createTexture({ size: [w, h], format: SCENE_FORMAT, usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING, label: `viewer bloom ${i}` });
      levels.push(level); views.push(level.createView());
    }
    // (Each pass's parameters: its source's texel, then the threshold and knee, written each frame.)
    const prefilter = makeBloomGroup(device, bloomPipelines, rampSampler, 'fsPrefilter', t.views.scene, params, t.width, t.height);
    const down: BindGroup[] = [], up: BindGroup[] = [];
    for (let i = 0; i + 1 < levels.length; i++) down.push(makeBloomGroup(device, bloomPipelines, rampSampler, 'fsDown', views[i], params, levels[i].width, levels[i].height));
    for (let i = 1; i < levels.length; i++) up.push(makeBloomGroup(device, bloomPipelines, rampSampler, 'fsUp', views[i], params, levels[i].width, levels[i].height));
    next = { targets: t, levels, views, prefilter, down, up, params, output: makeOutputGroup(t.scene, t.mask, t.depth, levels[0]) };
  } catch (error) {
    for (const l of levels) safeDestroy(l);
    for (const p of params) safeDestroy(p);
    throw error;
  }
  if (existing) releaseBloomChain(existing);
  return next;
}

function runBloomPass(
  device: Device,
  bloomPipelines: Map<string, Pipeline>,
  enc: { beginRenderPass(d: object): RenderPass },
  target: View,
  entry: string,
  group: BindGroup,
  load: boolean,
): void {
  const pass = enc.beginRenderPass({ label: 'viewer bloom', colorAttachments: [{ view: target, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: load ? 'load' : 'clear', storeOp: 'store' }] });
  pass.setPipeline(getBloomPipeline(device, bloomPipelines, entry)); pass.setBindGroup(0, group); pass.draw(3); pass.end();
}

/** G15d.2: the bloom chain drawn from the scene — the prefilter, down the levels, back up adding into each. */
export function drawBloomChain(
  device: Device,
  bloomPipelines: Map<string, Pipeline>,
  enc: { beginRenderPass(d: object): RenderPass },
  b: ViewerBloomChain,
  environment: Environment,
  bloomKnee: Float32Array,
): BindGroup {
  // (The threshold is on the light as exposed; the chain reads the scene before its exposure, so it is divided by it.)
  const cfg = environment.bloom || {}, exposure = Math.max(1e-6, environment.exposure ?? 1);
  bloomKnee[0] = Math.max(0, cfg.threshold ?? 1) / exposure;
  bloomKnee[1] = Math.max(1e-6, cfg.knee ?? (cfg.threshold ?? 1) * 0.25) / exposure;
  for (const p of b.params) device.queue.writeBuffer(p, 8, bloomKnee);
  runBloomPass(device, bloomPipelines, enc, b.views[0], 'fsPrefilter', b.prefilter, false);
  for (let i = 0; i < b.down.length; i++) runBloomPass(device, bloomPipelines, enc, b.views[i + 1], 'fsDown', b.down[i], false);
  for (let i = b.up.length - 1; i >= 0; i--) runBloomPass(device, bloomPipelines, enc, b.views[i], 'fsUp', b.up[i], true);
  return b.output;
}

/** One half-resolution gather from the resolved scene, before the existing tone map, grade and outlines. */
export function drawFocusPass(
  device: Device,
  focusPipeline: Pipeline | null,
  focusPass: ViewerFocusPass | null,
  focusParams: Float32Array,
  enc: ReturnType<Device['createCommandEncoder']>,
  t: ViewerTargets,
  bloom: Texture,
  aspect: number,
  camera: Camera,
  environment: Environment,
  pixelRatio: number,
  antialias: boolean,
  makeOutputGroup: MakeOutputGroupFn,
): { pipeline: Pipeline; pass: ViewerFocusPass; output: BindGroup } {
  let pipeline = focusPipeline;
  if (!pipeline) {
    const module = device.createShaderModule({ code: depthOfFieldWGSL(antialias), label: 'viewer depth of field' });
    pipeline = device.createRenderPipeline({ label: 'viewer depth of field', layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] }, primitive: { topology: 'triangle-list' } });
  }
  let f = focusPass;
  if (!f || f.targets !== t) {
    let color: Texture | null = null;
    let params: Buffer | null = null;
    let next: ViewerFocusPass;
    try {
      color = device.createTexture({ size: [Math.max(1, Math.ceil(t.width / 2)), Math.max(1, Math.ceil(t.height / 2))], format: SCENE_FORMAT, usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING, label: 'viewer focus half' });
      params = device.createBuffer({ size: 80, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer focus params' });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: t.scene.createView() }, { binding: 1, resource: t.depth.createView() }, { binding: 2, resource: { buffer: params } }] });
      next = { targets: t, color, params, group, bloom, output: makeOutputGroup(t.scene, t.mask, t.depth, bloom, color) };
    } catch (error) {
      safeDestroy(color);
      safeDestroy(params);
      throw error;
    }
    if (f) {
      safeDestroy(f.color);
      safeDestroy(f.params);
    }
    f = next;
  }
  if (f.bloom !== bloom) { f.bloom = bloom; f.output = makeOutputGroup(t.scene, t.mask, t.depth, bloom, f.color); }
  const cfg = environment.depthOfField;
  focusParams.set(invert(camera.projectionMatrix(aspect)));
  focusParams[16] = cfg && 'focus' in cfg ? cfg.focus : 1;
  focusParams[17] = cfg && 'focus' in cfg ? Math.max(0, Math.min(24, cfg.blur ?? 8)) * pixelRatio : 0;
  device.queue.writeBuffer(f.params, 0, focusParams);
  const pass = enc.beginRenderPass({ label: 'viewer depth of field', colorAttachments: [{ view: f.color.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }] });
  pass.setPipeline(pipeline); pass.setBindGroup(0, f.group); pass.draw(3); pass.end();
  return { pipeline, pass: f, output: f.output };
}
