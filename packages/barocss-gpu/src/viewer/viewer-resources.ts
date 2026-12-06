import type { Buffer, Texture } from './gpu.js';
import type { Geometry, ImageTexture, Mesh } from './scene.js';
import { SAMPLES } from './viewer-types.js';
import type { ViewerTargets } from './viewer-types.js';

/** Pipeline cache counts held by a Viewer instance. */
export interface ViewerPipelineStats {
  surface: number;
  mip: number;
  env: number;
  bloom: number;
  focus: number;
  customShaders: number;
  total: number;
}

/** Point-in-time snapshot of GPU resource allocations, pipeline cache counts, and device recovery status. */
export interface ViewerResourceStats {
  ready: boolean;
  recovering: boolean;
  disposed: boolean;
  deviceLosses: number;
  geometries: { count: number; gpuCount: number; estimatedBytes: number };
  textures: { count: number; gpuCount: number; estimatedBytes: number };
  meshes: { total: number; visible: number; instanced: number; instanceBufferBytes: number };
  renderTargets: { count: number };
  pathTraces: { count: number };
  objectBufferBytes: number;
  estimatedGpuBytes: number;
  pipelines: ViewerPipelineStats;
}

export interface ViewerResourceSnapshotInput {
  ready: boolean;
  recovering: boolean;
  disposed: boolean;
  deviceLosses: number;
  geometries: ReadonlySet<Geometry>;
  textures: ReadonlySet<ImageTexture>;
  meshes: readonly Mesh[];
  renderTargetCount: number;
  pathTraceCount: number;
  objectBuffer: Buffer | null | undefined;
  targets: ViewerTargets | null;
  pickTargets: { width: number; height: number } | null;
  shadowMap: Texture | null;
  shadowLayers: number;
  pipelines: {
    surface: number;
    mip: number;
    env: number;
    bloom: number;
    focus: number;
    customShaders: number;
  };
}

function bytesPerPixelOf(format: string): number {
  switch (format) {
    case 'rgba16float': return 8;
    case 'rg32float': return 8;
    case 'r32float':
    case 'r32uint':
    case 'depth32float':
    case 'rgba8unorm':
    case 'rgba8unorm-srgb':
    case 'bgra8unorm':
    case 'bgra8unorm-srgb':
    case 'rg16float':
      return 4;
    case 'r16uint':
    case 'r16float':
      return 2;
    default:
      return 4;
  }
}

function textureBytes(texture: Texture | null | undefined, samples = 1, layers = 1): number {
  if (!texture) return 0;
  return texture.width * texture.height * bytesPerPixelOf(texture.format) * samples * layers;
}

function bufferBytes(buffer: Buffer | null | undefined): number {
  return buffer?.size ?? 0;
}

/** Compute an immutable resource and pipeline telemetry snapshot for a Viewer instance. */
export function computeViewerResourceStats(input: ViewerResourceSnapshotInput): ViewerResourceStats {
  let geometryGpuCount = 0;
  let geometryBytes = 0;
  for (const g of input.geometries) {
    if (g.gpu) {
      geometryGpuCount++;
      geometryBytes += bufferBytes(g.gpu.positions)
        + bufferBytes(g.gpu.normals)
        + bufferBytes(g.gpu.colors)
        + (g.gpu.ownUVs ? bufferBytes(g.gpu.uvs) : 0)
        + bufferBytes(g.gpu.indices);
    }
    if (g.scalarGpu) {
      geometryBytes += bufferBytes(g.scalarGpu.positions)
        + bufferBytes(g.scalarGpu.normals)
        + bufferBytes(g.scalarGpu.values);
    }
  }

  let textureGpuCount = 0;
  let textureGpuBytes = 0;
  for (const t of input.textures) {
    if (t.gpu) {
      textureGpuCount++;
      // Include ~1.33x mipmap chain overhead for colour textures + optional IBL lighting maps.
      textureGpuBytes += Math.round(textureBytes(t.gpu.texture) * 1.33);
      if (t.gpu.lighting) {
        textureGpuBytes += Math.round(textureBytes(t.gpu.lighting.specular) * 1.33)
          + textureBytes(t.gpu.lighting.irradiance);
      }
    }
  }

  let visibleMeshes = 0;
  let instancedMeshes = 0;
  let instanceBufferBytes = 0;
  for (const m of input.meshes) {
    if (m.visible) visibleMeshes++;
    if (m.instances) {
      instancedMeshes++;
      instanceBufferBytes += bufferBytes(m.instances.buffer);
    }
  }

  const objectBufferBytes = bufferBytes(input.objectBuffer);

  let targetBytes = 0;
  if (input.targets) {
    const t = input.targets;
    targetBytes += textureBytes(t.msaa, SAMPLES)
      + textureBytes(t.scene)
      + textureBytes(t.depth, t.msaa ? SAMPLES : 1)
      + textureBytes(t.mask)
      + textureBytes(t.maskDepth)
      + textureBytes(t.capFront)
      + textureBytes(t.capFrontSamples, SAMPLES);
  }
  if (input.pickTargets) {
    // r32uint id + r32float z + r32uint instance + depth32float = 16 bytes/pixel + 768 B readback buffer
    targetBytes += input.pickTargets.width * input.pickTargets.height * 16 + 768;
  }
  if (input.shadowMap) {
    targetBytes += textureBytes(input.shadowMap, 1, Math.max(1, input.shadowLayers));
  }

  const pipelines: ViewerPipelineStats = {
    surface: input.pipelines.surface,
    mip: input.pipelines.mip,
    env: input.pipelines.env,
    bloom: input.pipelines.bloom,
    focus: input.pipelines.focus,
    customShaders: input.pipelines.customShaders,
    total: input.pipelines.surface
      + input.pipelines.mip
      + input.pipelines.env
      + input.pipelines.bloom
      + input.pipelines.focus,
  };

  return {
    ready: input.ready,
    recovering: input.recovering,
    disposed: input.disposed,
    deviceLosses: input.deviceLosses,
    geometries: { count: input.geometries.size, gpuCount: geometryGpuCount, estimatedBytes: geometryBytes },
    textures: { count: input.textures.size, gpuCount: textureGpuCount, estimatedBytes: textureGpuBytes },
    meshes: { total: input.meshes.length, visible: visibleMeshes, instanced: instancedMeshes, instanceBufferBytes },
    renderTargets: { count: input.renderTargetCount },
    pathTraces: { count: input.pathTraceCount },
    objectBufferBytes,
    estimatedGpuBytes: geometryBytes + textureGpuBytes + instanceBufferBytes + objectBufferBytes + targetBytes,
    pipelines,
  };
}
