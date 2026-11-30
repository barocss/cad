import { BufferUsage, TextureUsage, type Device, type Pipeline, type Texture } from './gpu.js';
import type { ImageTexture } from './scene.js';
import { ENV_LEVELS, IRRADIANCE_SIZE, envWGSL, mipWGSL } from './shaders.js';

/** One environment pass: an entry point of envWGSL from a source into a target's level, with its four parameters. */
export function runEnvPass(
  device: Device,
  envPipelines: Map<string, Pipeline>,
  envSampler: object,
  entry: string,
  source: Texture,
  target: Texture,
  level: number,
  format: string,
  params: readonly number[],
): void {
  const key = `${entry}:${format}`;
  let pipeline = envPipelines.get(key);
  if (!pipeline) {
    const module = device.createShaderModule({ code: envWGSL, label: 'viewer environment' });
    pipeline = (device as unknown as { createRenderPipeline(d: object): Pipeline }).createRenderPipeline({
      label: `viewer environment ${entry}`, layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: entry, targets: [{ format }] }, primitive: { topology: 'triangle-list' },
    });
    envPipelines.set(key, pipeline);
  }
  // (The BRDF table reads nothing: its pass has no bindings.)
  const sourced = entry !== 'fsLut', buffer = sourced ? device.createBuffer({ size: 16, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer environment parameters' }) : null;
  try {
    if (buffer) device.queue.writeBuffer(buffer, 0, new Float32Array(params));
    const group = buffer ? device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: source.createView() }, { binding: 1, resource: envSampler }, { binding: 2, resource: { buffer } },
    ] }) : null;
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({ label: `viewer environment ${entry}`, colorAttachments: [{ view: target.createView({ baseMipLevel: level, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    pass.setPipeline(pipeline); if (group) pass.setBindGroup(0, group); pass.draw(3); pass.end();
    device.queue.submit([enc.finish()]);
  } finally {
    buffer?.destroy();
  }
}

/**
 * G15b: an environment map's lighting — its reflections prefiltered by GGX, a mip level each from roughness 0 to 1
 * (ENV_LEVELS, from at most 1024 across), and its diffuse light (IRRADIANCE_SIZE) — made on first use and kept with it.
 */
export function ensureEnvLighting(
  device: Device,
  envPipelines: Map<string, Pipeline>,
  envSampler: object,
  map: ImageTexture,
): { specular: Texture; irradiance: Texture } {
  const gpu = map.gpu!;
  if (gpu.lighting) return gpu.lighting;
  const srcW = map.width, srcLevels = Math.floor(Math.log2(Math.max(map.width, map.height))) + 1;
  const w = Math.max(8, Math.min(1024, 2 ** Math.floor(Math.log2(srcW)))), levels = Math.min(ENV_LEVELS, Math.floor(Math.log2(w / 2)) + 1);
  const specular = device.createTexture({ size: [w, w / 2], format: 'rgba16float', mipLevelCount: levels, usage: TextureUsage.TEXTURE_BINDING | TextureUsage.RENDER_ATTACHMENT, label: 'viewer environment reflections' });
  const irradiance = device.createTexture({ size: [IRRADIANCE_SIZE[0], IRRADIANCE_SIZE[1]], format: 'rgba16float', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.RENDER_ATTACHMENT, label: 'viewer environment diffuse' });
  for (let level = 0; level < levels; level++) runEnvPass(device, envPipelines, envSampler, 'fsSpecular', gpu.texture, specular, level, 'rgba16float', [levels > 1 ? level / (levels - 1) : 0, srcW, srcLevels, 128]);
  runEnvPass(device, envPipelines, envSampler, 'fsIrradiance', gpu.texture, irradiance, 0, 'rgba16float', [0, srcW, srcLevels, 512]);
  gpu.lighting = { specular, irradiance };
  return gpu.lighting;
}

/** Fill a texture's mip levels, each a filtered half of the one above. */
export function generateTextureMips(
  device: Device,
  mipPipelines: Map<string, Pipeline>,
  mipSampler: object,
  texture: Texture,
  format: string,
  levels: number,
): void {
  let pipeline = mipPipelines.get(format);
  if (!pipeline) {
    const module = device.createShaderModule({ code: mipWGSL, label: 'viewer mips' });
    // (Synchronous creation: mips are made while drawing.)
    pipeline = (device as unknown as { createRenderPipeline(d: object): Pipeline }).createRenderPipeline({
      label: 'viewer mips', layout: 'auto', vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format }] }, primitive: { topology: 'triangle-list' },
    });
    mipPipelines.set(format, pipeline);
  }
  const enc = device.createCommandEncoder();
  for (let level = 1; level < levels; level++) {
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) }, { binding: 1, resource: mipSampler },
    ] });
    const pass = enc.beginRenderPass({ label: 'viewer mip', colorAttachments: [{ view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
    pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.draw(3); pass.end();
  }
  device.queue.submit([enc.finish()]);
}
