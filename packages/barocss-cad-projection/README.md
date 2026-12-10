# @barocss/cad-projection

Headless, deterministic CPU hidden-line CAD geometry projection with exact SVG vector export and CPU-rendered PNG output. Zero GPU, browser, DOM, canvas, React, CAD Model, or Studio dependencies.

`@barocss/cad-projection` delegates exact B-rep hidden-line removal (HLR) to `@barocss/cad`'s `projectBrepHiddenLines` and adds mixed-scene adaptation (B-rep, NURBS curves, UV-trimmed surfaces, triangle meshes, Direct sources), exact 2D vector fill visibility clipping, compact SVG export, and CPU rasterization / PNG encoding.

## Quick Start

```ts
import {
  projectGeometry,
  projectGeometryFourViews,
  renderSvg,
  renderPng,
} from '@barocss/cad-projection';
import { writeFile } from 'node:fs/promises';
import type { Brep, Curve, Surface } from '@barocss/cad';

export async function exportInspection(
  brep: Brep,
  curve: Curve,
  surface: Surface,
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
) {
  const items = [
    { id: 'solid', kind: 'brep', brep },
    { id: 'wire', kind: 'curve', curve },
    { id: 'sheet', kind: 'surface', surface },
    { id: 'triangles', kind: 'mesh', positions, indices, open: true },
  ] as const;

  const doc = projectGeometry(items, {
    camera: { position: [320, -440, 280], target: [100, 0, 100], up: [0, 0, 1] },
    fills: [{ item: 'solid', color: '#dbeafe' }],
  });

  await writeFile('part.svg', renderSvg(doc, { compactFills: true }));
  await writeFile('part.png', await renderPng(doc, { hiddenLines: true }));
  await writeFile('part-four.png', await renderPng(projectGeometryFourViews(items)));
}
```

## Public API

### Scene & B-Rep Projection
- `projectGeometry(items, options?)` — project mixed scenes (`brep`, `curve`, `surface` with UV trims, `mesh`, `hidden`, `empty`) with per-item `coverage` receipts and `complete` / `partial` flags.
- `projectGeometryFourViews(items, options?)` — front, top, right, and isometric four-view projection of a mixed scene.
- `projectGeometrySixViews(items, options?)` — standard six-view orthographic projection (`front`, `back`, `top`, `bottom`, `right`, `left`) of a mixed scene (renders as a 3 × 2 sheet, default `1500 × 1000`).
- `projectBreps(breps, options?)` / `projectFourViews(breps, options?)` / `projectSixViews(breps, options?)` — direct B-rep projection returning unchanged kernel `BrepProjection` views and diagnostics.
- `projectDirectGeometry(data, options?)` / `projectModel(model, options?)` — compile Direct sources or native `Model` objects without importing CAD Model or Studio.
- `projectionGeometryFromDirect(data)` / `projectionGeometryFromModel(model)` — convert sources into tagged `ProjectionItem[]` for composition.

### Rendering & Low-Level Helpers
- `renderSvg(document, options?)` — standalone SVG string preserving exact kernel lines and affine elliptical arcs (`transform="matrix(...)"`), optional `hiddenLines`, `faceGuideStyle` (`'illustration' | 'continuous'`), and `compactFills` (directed-edge cancellation).
- `renderPng(document, options?)` — deterministic RGB PNG (`Promise<Uint8Array>`) rasterized purely on CPU using `CompressionStream`.
- `viewsFor(orientation?)`, `principalViewsFor(orientation?)`, `allViewsFor(orientation?)`, `VIEWS`, `VIEW_IDS`, `PRINCIPAL_VIEW_IDS`, `EXTENDED_VIEW_IDS`, `ORIENTATIONS` — standard third-angle six-principal orthographic and axonometric (`iso`, `dimetric`, `trimetric`) view frames.
- `curvePoints(curve)`, `curveSvg(curve)`, `rasterSegment(...)`, `rasterDepthTriangle(...)`, `encodePng(...)`, `compactFillPolygons(...)`.
- `@barocss/cad-projection/compression` — shared `crc32`, `compress`, and `deflateZlib`.

## Input Coverage & Limits

| Input | Route | Notes |
| --- | --- | --- |
| Solid / sheet / facet B-rep | `{ id, kind: 'brep', brep }` | Kernel HLR (`projectBrepHiddenLines`) |
| Free NURBS Curve | `{ id, kind: 'curve', curve, interval? }` | Analytic lines/circles preserved; others adaptively sampled |
| NURBS Surface (with UV trims) | `{ id, kind: 'surface', surface, trims? }` | Exact UV slab arrangement decomposition |
| Indexed mesh / triangle soup | `{ id, kind: 'mesh', positions, indices, open? }` | Native facet adapter with non-manifold triangle-sheet fallback |
| Direct / compiled Model | `projectDirectGeometry` / `projectModel` | Atomic validation (`ProjectionSourceError`) |

- Cameras are strictly orthographic (`position - target` defines viewing direction; auto-fitted to view bounds).
- Valid image dimensions: positive integers up to `8192` per side and `32,000,000` total pixels.
- Non-circular curves and general silhouettes emit `POLYLINE_APPROXIMATION` diagnostics.
- Scope boundaries: exact HLR lives in `@barocss/cad`; ISO/ASME 2D engineering drawing sheets (GD&T, dimensions, DXF/PDF) live in `@barocss/cad-model` / `@barocss/cad-drawing`; interactive 3D WebGPU rendering lives in `@barocss/gpu`.

## Commands

```sh
pnpm --filter @barocss/cad-projection type-check
pnpm --filter @barocss/cad-projection build:library
pnpm --filter @barocss/cad-projection check:coverage
pnpm --filter @barocss/cad-projection test:fast
pnpm --filter @barocss/cad-projection test
pnpm --filter @barocss/cad-projection test:consumer
```
