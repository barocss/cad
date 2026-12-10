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
- `projectGeometrySixViews(items, options?)` — standard six-view third-angle orthographic projection (`front`, `back`, `top`, `bottom`, `right`, `left`) of a mixed scene (renders as a 3 × 2 sheet, default `1500 × 1000`).
- `projectBreps(breps, options?)` / `projectFourViews(breps, options?)` / `projectSixViews(breps, options?)` — direct B-rep projection returning unchanged kernel `BrepProjection` views, optional vector/raster fills (`fillMode: 'vector' | 'raster'`), `adaptiveQuality`, and diagnostics.
- `projectDirectGeometry(data, options?)` / `projectModel(model, options?)` — compile Direct sources or native `Model` objects without importing CAD Model or Studio.
- `projectionGeometryFromDirect(data)` / `projectionGeometryFromModel(model)` — convert sources into tagged `ProjectionItem[]` for composition.
- `projectExplodedText(contours, options?)` / `explodedTextProjectionItems(contours, options?)` — convert glyph contours into exact cubic NURBS curves and optional extruded solid B-reps.

### AI Visual Oracle, Visual Diff, Explode & Detail Views
- `inspectBreps(breps, options?)` / `renderInspectionSheet(meshes, breps, options?)` — re-entrant headless AI Visual Oracle rendering 1–6 views with exact HLR edges, CPU shading (`'none' | 'flat' | 'shaded'`), Set-of-Mark face & edge labels (`legend` / `edgeLegend`), highlight filters, and 3D `clipPlane` cutaway sections.
- `renderVisualDiff(beforeBreps, afterBreps, options?)` — deterministic Before/After visual diff highlighting added (green), removed (red), and depth-modified regions with per-view pixel and face change statistics.
- `explodeBreps(breps, options?)` / `explodeProjectionItems(items, options?)` — immutable radial or explicit-offset assembly explosion for B-reps, meshes, NURBS surfaces, and free curves.
- `createDetailView(view, options)` / `clipProjectionToRegion(...)` / `RenderOptions.details` — magnified circular or rectangular detail callouts with exact analytic arc/segment clipping.

### Rendering & Low-Level Helpers
- `renderSvg(document, options?)` — standalone SVG string preserving exact kernel lines and affine elliptical arcs (`transform="matrix(...)"`), optional `hiddenLines`, `faceGuideStyle` (`'illustration' | 'continuous'`), `compactFills` (directed-edge cancellation), `semanticMetadata` (`data-item`, `data-face`, `data-edge-kind`, `data-visible`), and `details` callouts.
- `renderPng(document, options?)` — deterministic RGB PNG (`Promise<Uint8Array>`) rasterized purely on CPU using `CompressionStream`.
- `viewsFor(orientation?)`, `principalViewsFor(orientation?)`, `allViewsFor(orientation?)`, `dimetricView(o?)`, `trimetricView(o?)`, `viewProjectionMatrix(view)`, `cameraToView(camera)`, `VIEWS`, `VIEW_IDS`, `PRINCIPAL_VIEW_IDS`, `AXONOMETRIC_VIEW_IDS`, `EXTENDED_VIEW_IDS`, `ORIENTATIONS` — standard third-angle six-principal orthographic and axonometric (`iso`, `dimetric`, `trimetric`) view frames.
- `curvePoints(curve)`, `curveSvg(curve)`, `rasterSegment(...)`, `rasterDepthTriangle(...)`, `rasterFillPolygons(...)`, `rasterFillMeshes(...)`, `encodePng(...)`, `compactFillPolygons(...)`.

### Subpath Exports
- `@barocss/cad-projection` — full public API
- `@barocss/cad-projection/views` — view frames, projection matrices, `cameraToView`
- `@barocss/cad-projection/render` — `renderSvg`, `renderPng`, `curveSvg`
- `@barocss/cad-projection/detail` — detail-view clipping primitives
- `@barocss/cad-projection/inspect` — headless AI Visual Oracle (`inspectBreps`, `renderInspectionSheet`)
- `@barocss/cad-projection/diff` — Before/After visual diff (`renderVisualDiff`)
- `@barocss/cad-projection/explode` — immutable assembly explosion (`explodeBreps`, `explodeProjectionItems`)
- `@barocss/cad-projection/compression` — shared `crc32`, `compress`, and `deflateZlib`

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
