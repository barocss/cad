# @barocss/cad-projection

Project native `@barocss/cad` B-reps into engineering views. Export SVG vectors or CPU-rendered PNG bytes. No GPU, browser, DOM, canvas, React, CAD Model, or Studio is required.

The package calls the kernel's `projectBrepHiddenLines`. It does not implement another hidden-line projector. CAD Model reuses its standard view definitions, curve sampler, CPU stroke primitive, and PNG encoder. Dependencies flow from CAD Model to Projection to CAD.

## Use

```ts
import { projectBreps, renderSvg, renderPng } from '@barocss/cad-projection';
import { writeFile } from 'node:fs/promises';
import type { Brep } from '@barocss/cad';

async function exportPart(breps: readonly Brep[]) {
  const sheet = projectBreps(breps);
  await writeFile('part.svg', renderSvg(sheet));
  await writeFile('part.png', await renderPng(sheet));

  const top = projectBreps(breps, { view: 'top' });
  await writeFile('top.png', await renderPng(top, { width: 320, height: 240 }));
  console.log(sheet.diagnostics, sheet.notes);
}
```

Run the independent two-hole plate example with Node 22.19.0 and the workspace's installed dependencies:

```sh
pnpm --filter @barocss/cad-projection example /tmp/cad-projection-example
```

The example runner bundles `examples/plate.ts` with the existing esbuild installation. It does not download dependencies or start a browser. The output directory defaults to `/tmp/cad-projection-example`. Generated evidence files belong outside the repository.

## API

- `projectBreps(breps, options?)` returns `{ views, diagnostics, notes }`. Each view contains the unchanged kernel `BrepProjection`, including persistent edge names, hidden/visible pieces, and analytic circle provenance. No B-rep is changed.
- `renderSvg(document, options?)` returns a standalone SVG string.
- `renderPng(document, options?)` returns `Promise<Uint8Array>` containing an RGB PNG on a white background.

Projection options: `view` is `front`, `top`, `right`, `iso`, or `{ toward, up }`. `toward` points from the model to the viewer. Omit `view` for four views. `orientation` selects the front side (`y-`, `x+`, `y+`, or `x-`). Kernel options `prefixes`, `tangentEdges`, and `segmentsPerQuarter` pass through.

Render options: `width`, `height`, `padding` (28 pixels by default), and `hiddenLines` (true by default). Four views default to 1000 × 1000 pixels: front at top left, top at top right, right at bottom left, and isometric at bottom right. A single view defaults to 500 × 500. Each cell fits its own bounds. This is an inspection layout, not an aligned drawing sheet at a shared engineering scale. Valid dimensions are positive integers up to 8192 per side and 32 million pixels total. Padding must leave a positive cell area.

Visible edges use solid dark strokes. Hidden edges use thin gray strokes with 4-pixel dashes and gaps. Duplicate pieces marked `ink: false` by the kernel are retained in projection data and omitted from output. Public images contain no view captions, face numbers, or face legend. Existing Agent outputs retain their face numbers, fill, legend, and layout through CAD Model's renderer.

Low-level exports include `viewsFor`, `VIEWS`, `VIEW_IDS`, `ORIENTATIONS`, `curvePoints`, `curveSvg`, `rasterSegment`, and `encodePng`. `@barocss/cad-projection/compression` supplies shared CRC-32 and deflate helpers. Most callers need only the three main functions.

## Accuracy and limits

SVG preserves the kernel's lines and analytic projected circular arcs as vectors. Arcs use their full affine basis `center + u cos(t) + v sin(t)`. This supports non-orthogonal ellipse axes, reflection, full circles, and clipped parameter intervals without fitting a replacement circle or connecting trim endpoints with a chord. Singular edge-on arcs include interior line extrema. Arc path intervals are split into spans no larger than half a turn. Public curve render helpers refuse nonfinite values, coordinates or angles above magnitude 1e12, and sweeps above 10000π radians. SVG uses JavaScript number precision. It does not claim exact rational arithmetic or directed source-edge traversal.

The native B-rep must carry a representation that the kernel recognizes as circular. Other curves, including unsupported circular representations and general NURBS, can be returned as sampled polylines. Each such edge produces `POLYLINE_APPROXIMATION` in `diagnostics`. General silhouettes can also derive from tessellation, even when simplified to a straight segment. See `notes` for the general fidelity boundary.

Visibility uses the kernel's tessellated faces, sampled curve probes, and tolerance policy. Exact SVG arc geometry does not make visibility boundaries exact. Increase `segmentsPerQuarter` when suitable; this does not certify a geometric tolerance. PNG rasterizes strokes on the CPU and uses the existing Agent curve sampler (64 steps per turn, at least four per arc). PNG pixels are not an exact curve representation. There is no surface fill in this package.

Empty input, invalid view directions, invalid output dimensions, and kernel failures throw errors. They do not produce a successful blank result. Unsupported geometry is subject to the kernel's own refusal or sampled-output behavior. This package does not import files, create sections, or repair B-reps.

## Workspace checks

Use the existing Node 22.19.0 installation and installed dependencies. Build the kernel first. Run heavy checks through the workspace gate, one at a time:

```sh
pnpm --filter @barocss/cad-projection type-check
pnpm --filter @barocss/cad-projection build:library
pnpm --filter @barocss/cad-projection test
pnpm --filter @barocss/cad-projection test:consumer
```

The build writes package-only JavaScript and declarations into `dist`, using the kernel's built declarations. Packaged exports use `dist` and work in Node without a TypeScript loader. Workspace source exports follow the other CAD packages. Tests cover a native two-hole plate, all four views, analytic circles, hidden walls, actual PNG dash gaps, output sizes, clipped/reflected/full-turn SVG arcs, and edge-on extrema.
