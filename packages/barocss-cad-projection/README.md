# @barocss/cad-projection

Project native `@barocss/cad` B-reps into one orthographic camera image. Export SVG vectors or CPU-rendered PNG bytes. No GPU, browser, DOM, canvas, React, CAD Model, or Studio is required.

The package calls the kernel's `projectBrepHiddenLines`. It does not implement another hidden-line projector. CAD Model reuses its standard view definitions, curve sampler, CPU stroke primitive, and PNG encoder. Dependencies flow from CAD Model to Projection to CAD.

## Use

```ts
import { projectBreps, projectFourViews, renderSvg, renderPng } from '@barocss/cad-projection';
import { writeFile } from 'node:fs/promises';
import type { Brep } from '@barocss/cad';

async function exportPart(breps: readonly Brep[]) {
  const image = projectBreps(breps, {
    camera: { position: [320, -440, 280], target: [100, 0, 100], up: [0, 0, 1] },
  });
  await writeFile('part.svg', renderSvg(image));
  await writeFile('part.png', await renderPng(image)); // 500 × 500, visible edges
  await writeFile('part-hidden.png', await renderPng(image, { hiddenLines: true }));

  const four = projectFourViews(breps); // explicit 1000 × 1000 inspection sheet
  await writeFile('part-four.png', await renderPng(four));

  const top = projectBreps(breps, { view: 'top' });
  await writeFile('top.png', await renderPng(top, { width: 320, height: 240 }));
  console.log(image.diagnostics, image.notes);
}
```

Run the independent two-hole plate example with Node 22.19.0 and the workspace's installed dependencies:

```sh
pnpm --filter @barocss/cad-projection example /tmp/cad-projection-example
```

The example runner bundles `examples/plate.ts` with the existing esbuild installation. It does not download dependencies or start a browser. The output directory defaults to `/tmp/cad-projection-example`. Generated evidence files belong outside the repository.

## API

- `projectBreps(breps, options?)` projects one view and returns `{ views, diagnostics, notes }`. Each view contains the unchanged kernel `BrepProjection`, including persistent edge names, hidden/visible pieces, and analytic circle provenance. No B-rep is changed.
- `projectFourViews(breps, options?)` explicitly projects front, top, right, and isometric views. Its options omit `view` and `camera`.
- `renderSvg(document, options?)` returns a standalone SVG string.
- `renderPng(document, options?)` returns `Promise<Uint8Array>` containing an RGB PNG on a white background.

Projection options: `camera` accepts a `ProjectionCamera` with `position`, `target`, and `up` vectors. All three are required. Viewing direction is `position - target`; `up` sets roll. The camera is orthographic. The renderer auto-fits model bounds, so camera distance does not set zoom and target translation does not provide pan. There is no perspective camera. Position and target must differ; up must be nonzero and must not be parallel to the viewing direction.

Alternatively, `view` is `front`, `top`, `right`, `iso`, or `{ toward, up }`. `toward` points from the model to the viewer. Do not combine `camera` and `view`. Omit both for a single isometric view. `orientation` selects the standard front side (`y-`, `x+`, `y+`, or `x-`) and its related standard views; a custom camera supplies its own direction. Kernel options `prefixes`, `tangentEdges`, and `segmentsPerQuarter` pass through.

Render options: `width`, `height`, `padding` (28 pixels by default), and `hiddenLines` (false by default). Pass `{ hiddenLines: true }` to include dashed hidden edges in SVG or PNG. Projection data always retains hidden pieces. `projectBreps` defaults to one 500 × 500 image. The explicit `projectFourViews` output defaults to 1000 × 1000 pixels: front at top left, top at top right, right at bottom left, and isometric at bottom right. Each cell fits its own bounds. This is an inspection layout, not an aligned drawing sheet at a shared engineering scale. Valid dimensions are positive integers up to 8192 per side and 32 million pixels total. Padding must leave a positive cell area.

Visible edges use solid dark strokes. When enabled, hidden edges use thin gray strokes with 4-pixel dashes and gaps. Duplicate pieces marked `ink: false` by the kernel are retained in projection data and omitted from output. Public images contain no view captions, face numbers, or face legend. Existing Agent outputs retain their face numbers, fill, legend, and layout through CAD Model's renderer.

Low-level exports include `viewsFor`, `VIEWS`, `VIEW_IDS`, `ORIENTATIONS`, `curvePoints`, `curveSvg`, `rasterSegment`, and `encodePng`. `@barocss/cad-projection/compression` supplies shared CRC-32 and deflate helpers. Most callers need only `projectBreps`, `renderSvg`, and `renderPng`.

## Input coverage

The input boundary is native `Brep`, with no list of allowed primitive or feature names. Native outputs from primitives, gears, springs, SubD, sweeps, lofts, Boolean operations, fillets, and placed assemblies use this same boundary. A facet-mesh B-rep can also enter this path. Acceptance of the input type does not guarantee that every geometry or parameter combination will tessellate or project successfully. Kernel refusals propagate to the caller.

Raw `Curve`, `Surface`, Direct objects and UV trims are not `Brep` inputs. Raw STL/OBJ triangle arrays also need an existing native mesh-to-B-rep adapter before projection. This package does not currently supply a common adapter for all of these representations. A successful image of a representative shape is not certification of all available modeling operations or all of that shape's parameter values.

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

## Articulated robot fixture

`examples/robot-fixture.ts` exports the pure `buildRobot(pose)` builder. It creates 21 native B-rep components: a mounting plate with four bores, pedestal, support column, shoulder and elbow shafts and round housings, paired shaped links with pivot and lightening holes, wrist bearings and coupler, tool flange, gripper, and two jaws. The `home`, `reach`, and `folded` poses apply rigid transforms to the same component shapes. Part prefixes retain component identity in projected edge names.

This is a hand-posed visual assembly for projection tests. It does not certify robot kinematics, joint travel, collisions, loading, or dynamics. Shaft, housing, and support contacts are mechanical assembly details. The links use separate depth planes to avoid placing both link plates in the same solid space.

Run with the installed workspace dependencies and existing gate:

```sh
pnpm --filter @barocss/cad-projection test:robot
pnpm --filter @barocss/cad-projection example:robot /tmp/cad-projection-robot
```

The example writes one custom-camera SVG and PNG per pose (`robot-<pose>-camera.*`, 500 × 500). It also writes explicit four-view SVG and PNG files (`robot-<pose>-four.*`, 1000 × 1000). Each output has a separate `-hidden` comparison that enables hidden lines. It writes `robot-summary.json` with component names, view bounds, visible/hidden piece counts, fidelity notes, and approximation diagnostics. It uses Node only. Tests check distinct poses, deterministic repeats, input-order equivalence with matching prefixes, native input preservation, analytic arcs, hidden ink, output dimensions, and occlusion between components. There is no timing acceptance threshold. Select other test files with `pnpm --filter @barocss/cad-projection test projection`.
