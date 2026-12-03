# @barocss/cad-projection

Headless, deterministic CPU hidden-line CAD geometry projection with exact SVG vector export and CPU-rendered PNG output — with **zero browser, GPU, DOM, canvas, React, or Studio dependencies**.

`@barocss/cad-projection` builds on `@barocss/cad`'s exact B-rep hidden-line removal (`projectBrepHiddenLines`) and adds mixed-scene adaptation (B-rep solids, NURBS curves, UV-trimmed surfaces, triangle meshes, Direct sources), exact 2D fill visibility clipping, compact SVG export, and pure-CPU PNG rasterization for CI visual checks and multimodal AI verification (`query.render`).

## Quick start

<<< @/../samples/cad-projection.test.mjs#import

<<< @/../samples/cad-projection.test.mjs#project

This sample runs directly in CI via `pnpm --filter @barocss/library-docs test:samples`.

## Entry points

| Subpath | Purpose |
| --- | --- |
| `@barocss/cad-projection` | Scene & B-rep projection (`projectGeometry`, `projectGeometryFourViews`, `projectBreps`, `projectDirectGeometry`, `projectModel`) + `renderSvg` / `renderPng` |
| `@barocss/cad-projection/compression` | Zero-dependency `crc32`, `compress`, and `deflateZlib` utilities |
| `@barocss/cad-projection/inspect` | Diagnostic inspection helpers for projected curves, visibility intervals, and coverage receipts |

## Supported input coverage

| Input kind | Item descriptor | Routing & notes |
| --- | --- | --- |
| Solid / sheet / facet B-rep | `{ id, kind: 'brep', brep }` | Exact kernel HLR (`projectBrepHiddenLines`) |
| Free NURBS curve | `{ id, kind: 'curve', curve, interval? }` | Analytic lines & circles preserved; general curves adaptively sampled |
| UV-trimmed NURBS surface | `{ id, kind: 'surface', surface, trims? }` | Exact UV slab arrangement decomposition |
| Triangle mesh / soup | `{ id, kind: 'mesh', positions, indices, open? }` | Native facet adapter with non-manifold triangle-sheet fallback |
| Direct / compiled model | `projectDirectGeometry` / `projectModel` | Atomic validation (`ProjectionSourceError`) without Studio imports |

## Rendering options & boundaries

- **`renderSvg(doc, options?)`**: Preserves exact lines and affine elliptical arcs (`transform="matrix(...)"`), optional `hiddenLines`, `faceGuideStyle` (`'illustration' | 'continuous'`), and `compactFills` (directed-edge cancellation). Also powers semantic SVG hit metadata in [`@barocss/cad-react/sdk`](/packages/cad-react/sdk) `<CadDrawing />`.
- **`renderPng(doc, options?)`**: Deterministic RGB PNG (`Promise<Uint8Array>`) rasterized on CPU using standard `CompressionStream`.
- **Camera & pixel limits**: Cameras are strictly orthographic (`position - target` sets view direction, auto-fitted to bounds), supporting standard orthographic, isometric, dimetric, trimetric, and magnified detail views. Image dimensions must be positive integers up to `8192` per side and `32,000,000` total pixels.
- **Scope separation**: ISO/ASME title blocks, baseline/ordinate dimensions, GD&T callouts, and vector PDF/DXF sheet export live in [`@barocss/cad-model`](/packages/cad-model/); interactive WebGPU 3D rendering lives in [`@barocss/gpu`](/packages/gpu/).
