# BaroCSS CAD

**The AI-Native Browser CAD** — a pure-TypeScript B-rep & NURBS CAD system for designing manufacturable parts, reviewing 3D/2D diffs, and building with AI agents right in the browser (**zero WASM**).

It includes:
- **CAD Studio** (`apps/cad-studio`) — 5-Workspace IA (`Design · Assemble · Draw · Manufacture · Render`), `⌘K` 3D Spatial Pin AI Copilot, Generative Variant Explorer, Quick-Fit mode, Cloud ProjectStore / OPFS WAL, 3D Merge Viewer, and 1-click Release Evidence Pack.
- **BaroCSS Review** (`apps/cad-viewer`) — read-only `.bcad` & approval bundle review app with Before/After 3D diffs, interactive 2D HLR drawings, and Open-in-Studio handoff.
- **Casual Studio** (`apps/casual-studio`) — lightweight parametric recipe & fit-to-dimensions workspace.
- **Documentation & Showcase** (`apps/library-docs`) — guides, 77 interactive kernel algorithm visualizers, runnable samples, and AI-ready `/llms.txt` endpoints.

## Run from source

Use Node.js **22.19.0** and pnpm **9.15.4**.

```sh
git clone https://github.com/barocss/cad.git
cd cad
pnpm install --frozen-lockfile
pnpm dev
```

- **Studio**: `pnpm dev` → `http://127.0.0.1:52020` (append `?mode=quickfit&preset=nema17` for Quick-Fit mode)
- **BaroCSS Review**: `pnpm dev:viewer` → `http://127.0.0.1:53032`
- **Casual Studio**: `pnpm dev:casual`
- **Docs & Showcase**: `pnpm dev:docs`

## Workspace packages

### Core kernel & domain modules

`@barocss/cad` is the pure-TypeScript B-rep/NURBS kernel. Domain-specific fabrication, mechanical hardware, engineering simulation, and 3D engine adapters are split into zero-cross-coupling sibling packages that plug into `@barocss/cad` via `PartOperationRegistry`:

```text
@barocss/cad (Core B-rep / NURBS / Boolean / Surface / Thread kernel + PartOperationRegistry)
 ├── @barocss/cad-frames       Structural frames, weldments, section tables, gussets/beads & cut lists
 ├── @barocss/cad-sheet        Sheet metal (flanges, hems, jogs, forming), K-factor flat DXF, nesting & joinery
 ├── @barocss/cad-parts        Gears, drives, shafts, bearings, springs, cams, O-rings, hardware & ISO 286 fits
 ├── @barocss/cad-cae          FEA, thermal/CFD, 3/5-axis CAM, DFM, mold, tolerance, robotics & multiphysics (140+ modules)
 ├── @barocss/cad-interop      Three.js / Babylon.js / Pixi3D adapters, GLB/packet codecs, KiCad PCB & STEP healing
 └── @barocss/cad-projection   Deterministic 2D HLR vector SVG & CPU PNG technical drawing projection
```

| Package | Use it to |
| --- | --- |
| [`@barocss/cad`](packages/barocss-cad) | Build and inspect exact B-rep & NURBS solids, surfaces, mass properties, and STEP/IGES/STL/DXF exchange files. |
| [`@barocss/cad-frames`](packages/barocss-cad-frames) | Model structural frames, weldments, standard profile tables, gussets, end caps, weld beads, hardware, and CSV cut lists. |
| [`@barocss/cad-sheet`](packages/barocss-cad-sheet) | Design sheet-metal enclosures (flanges, hems, jogs, louvers, forming), unfold exact K-factor flat-pattern DXFs, nest blanks, and cut CNC joinery. |
| [`@barocss/cad-parts`](packages/barocss-cad-parts) | Generate standard mechanical parts (involute gears, belt/chain drives, shafts, bearings, springs, cams, O-rings, flanges, knobs, handwheels, eye bolts) and verify ISO 286 fits. |
| [`@barocss/cad-cae`](packages/barocss-cad-cae) | Run FEA, thermal/CFD, 3-axis & 5-axis CAM, DFM/cost, mold design, tolerance stack-up, robotics IK, mechanical design accelerators, structural codes, manufacturing physics, and multiphysics solvers. |
| [`@barocss/cad-interop`](packages/barocss-cad-interop) | Adapt CAD geometry to Three.js, Babylon.js, or Pixi3D, export GLB/binary transport packets, import KiCad PCBs, process point clouds, and heal STEP imports. |
| [`@barocss/cad-projection`](packages/barocss-cad-projection) | Project solids, curves, trimmed surfaces, and meshes into deterministic SVG vectors and CPU PNGs without a browser or GPU. |
| [`@barocss/cad-model`](packages/barocss-cad-model) | Work with editable `.bcad` Studio documents, assemblies, 2D drawings, engineering checks, and 132 agent actions. |
| [`@barocss/cad-react`](packages/barocss-cad-react) | Compose CAD geometry declaratively in JSX and embed `<CadViewport />` & `<CadDrawing />` via `@barocss/cad-react/sdk`. |
| [`@barocss/cad-worker`](packages/barocss-cad-worker) | Run off-main-thread B-rep evaluation and parallel Generative Variant Explorer worker pools. |
| [`@barocss/cad-cli`](packages/barocss-cad-cli) | Run headless CLI commands for `.bcad` inspection, export, and automation. |
| [`@barocss/gpu`](packages/barocss-gpu) | Render PBR scenes, MatCap shading, shadows, and DFM compute analyses with WebGPU. |
| [`@barocss/viewer`](packages/barocss-viewer) | Embed a framework-agnostic CAD review canvas with selection, inspection, and review snapshots. |
| [`@barocss/studio-ui`](packages/barocss-studio-ui) | Shared accessible Studio UI primitives, menus, popovers, and overlays. |
| [`@barocss/physics`](packages/barocss-physics) | Run bounded fixed-step engineering physics checks. |

## Model a part in TypeScript

```ts
import { param, part } from '@barocss/cad/api';

const plate = part('Plate')
  .parameter('Thickness', 6)
  .box({ w: 80, d: 50, h: param('Thickness') });

const thicker = plate.withParameters({ Thickness: 8 });
console.log(thicker.mass({ density: 2.7 }).volume); // 32000 mm³
```

## Connect an AI agent (MCP & `/llms.txt`)

Run the local MCP server (132 modeling, drawing, DFM, and robotics actions) against any `.bcad` document, or point coding agents at [`apps/library-docs/docs/public/llms.txt`](apps/library-docs/docs/public/llms.txt):

```sh
claude mcp add barocss-cad -- node apps/cad-studio/scripts/cad-mcp.mjs --doc ./part.bcad
```

See the [AI Copilot guide](apps/library-docs/docs/agent/index.md), [MCP and CLI guide](apps/library-docs/docs/agent/cli.md), and [AI-Ready Docs](apps/library-docs/docs/agent/ai-ready.md).

## Build and verify

```sh
pnpm build
pnpm build:viewer
pnpm build:casual
pnpm build:docs
pnpm --filter @barocss/library-docs check:docs
pnpm --filter @barocss/cad test:api-smoke
```

- **Public documentation & guides**: [`apps/library-docs/`](apps/library-docs/docs/index.md)
- **Versioning, SemVer policy & release runbook**: [`VERSIONING.md`](VERSIONING.md) · [`CHANGELOG.md`](CHANGELOG.md)
- **Kernel benchmarks & capability contracts**: [`packages/barocss-cad/BENCHMARKS.md`](packages/barocss-cad/BENCHMARKS.md) · [`fillet-shell-capabilities.md`](packages/barocss-cad/docs/fillet-shell-capabilities.md) · [`boolean-capabilities.md`](packages/barocss-cad/docs/boolean-capabilities.md)
- **Internal engineering & migration archives**: [`docs/engineering/`](docs/engineering/studio-app-boundaries.md), [`docs/migration/`](docs/migration/README.md), [`apps/cad-studio/handover/`](apps/cad-studio/handover/roadmap.md)
- **Issues**: [CAD Issues](https://github.com/barocss/cad/issues)

## License

[MIT](LICENSE). Copyright (c) 2026 easylogic.
