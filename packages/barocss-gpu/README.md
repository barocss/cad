# @barocss/gpu

A WebGPU renderer and scene API for drawing CAD meshes and other geometry on a canvas. Use it to create render scenes, control the camera and materials, batch repeated instances, accelerate picking, and manage GPU resources. Use `@barocss/viewer` for CAD document review and native selection references.

## Use in this workspace

Add `"@barocss/gpu": "workspace:*"` to a workspace consumer. Rendering requires a browser and device with WebGPU support. The CAD Studio app supplies its own WebGL2 fallback.

```ts
import { part } from '@barocss/cad/api';
import { scene, show } from '@barocss/gpu/api';
import { createViewer } from '@barocss/gpu/viewer';

export async function renderPart(canvas: HTMLCanvasElement) {
  const model = part('Block').box({ w: 30, d: 20, h: 10 });
  const viewer = await createViewer(canvas);
  show(viewer, scene().add(model.meshes(), { color: '#c8ccd2' }, { lines: true }));
  return viewer;
}
```

Dispose of the returned viewer when removing the canvas. Submit new meshes after changing the CAD model.

## Package Layers

`@barocss/gpu` separates its stable CAD viewport core from experimental simulation, animation, and compute helpers:

### CAD Viewport Core

| Import | Purpose |
| --- | --- |
| `@barocss/gpu/viewer` | WebGPU canvas renderer, orbit camera, CAD display modes, picking, and GPU resource lifecycle. |
| `@barocss/gpu/api` | Immutable scene composition and `show()`. |
| `@barocss/gpu` | Core scene data, mesh/material contracts, compiler, GPU instancing batching (`prepareInstancedBatches`), and CPU BVH picking (`buildSceneBvh`, `raycastSceneBvh`). |
| `@barocss/gpu/source` | Source API alias for the scene language. |

### Experimental Layer

| Import | Purpose |
| --- | --- |
| `@barocss/gpu/experimental` | Experimental animation clip samplers (`sampleEngine*Clip`), simulation display layers (`prepareClothLayer`, `prepareParticleLayer`, `ParticleLayerV0`), and GPU compute helpers (`computeExperimental`). May change without a major version bump. |

> **Backward compatibility**: The root `@barocss/gpu` entrypoint continues to re-export experimental helpers with `@deprecated` annotations so existing consumers remain unbroken. New code should import them from `@barocss/gpu/experimental`.

### Runtime Capability Detection (SSR-Safe)

Probe browser rendering capabilities safely before creating a WebGPU viewer:

```ts
import { detectGpuCapabilities, probeGpuCapabilities } from '@barocss/gpu/viewer';

// Synchronous SSR-safe pre-check ('webgpu' | 'webgl2' | '2d-hlr')
const syncCaps = detectGpuCapabilities();

// Async WebGPU adapter probe with adapter limits summary
const caps = await probeGpuCapabilities();
if (caps.recommendedBackend === '2d-hlr') {
  // Fall back cleanly to @barocss/cad-projection 2D HLR
}
```

## Commands

```sh
pnpm --filter @barocss/gpu lint
pnpm --filter @barocss/gpu type-check
pnpm --filter @barocss/gpu build:library
pnpm --filter @barocss/gpu test
```

[GPU reference](https://github.com/barocss/cad/blob/main/apps/library-docs/docs/packages/gpu/index.md) · [Examples](https://github.com/barocss/cad/tree/main/examples/gpu-scene) · [License](LICENSE)
