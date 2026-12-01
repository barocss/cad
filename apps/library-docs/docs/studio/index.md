# Studio

BaroCSS CAD Studio is the browser application for parametric B-Rep modeling, AI-assisted design, kinematic assemblies, 2D engineering drawings, DFM inspection, and WebGPU rendering.

Start with the [60-Second Quickstart](/guide/getting-started) or read the [Tour & 5-Workspace IA](/studio/tour) for shortcuts and layout details.

![BaroCSS CAD Studio viewport with a parametric part and inspector dock](/shots/home/studio.jpg)

## Five task-intent workspaces

Studio organizes every CAD task into five focused workspaces in the top bar, paired with a clean 3-panel layout (`Tree` / `Specs` / `Versions` on the left, viewport in the centre, inspector on the right):

| Workspace | Purpose | Start here |
| --- | --- | --- |
| **Design** | Sketch, extrude, fillet, parameters, Quick-Fit sliders & SubD | [Modeling](/studio/modeling) |
| **Assemble** | Place parts, mates, interference clearance & kinematic robots | [Assemblies and robots](/studio/assembly-workflows) |
| **Draw** | Exact 2D HLR sheets, 6-flyout tools, auto-dimensions & GD&T | [Drawings and manufacturing](/studio/drawing-workflows) |
| **Manufacture** | Consolidated `Print`, `Sheet`, `Frame`, `Mould` & `CAM` (Beta) checks, BOM & Shop Rows | [Manufacturing](/studio/manufacturing) |
| **Render** | Real-time WebGPU PBR materials, lighting, cameras & turntable stills | [Display and rendering](/studio/display-workflows) |

### Opt-in Domain Packs

Specialized vertical toolsets stay out of the way until you enable them in **Domain Packs**:

- **Robotics & URDF** — joint trees, gravity holding torques, path sweep checks, and URDF/MJCF/SDF/USD export.
- **Structural Frames & Welds** — 3D sketches, structural members, gussets, end caps, and cut lists.
- **Mould** — parting line, core/cavity halves, and draft checks (WebGPU).
- **SubD** — subdivision cage editing lowered to exact B-splines.
- **Developer** — kernel diagnostics, raw `.bcad` inspection, and agent trace tools.

## Companion workflows

- **Quick-Fit & Casual Studio:** Tune exposed parameters with live sliders and shareable `?mode=quickfit` URLs — see [Quick-Fit & Casual Studio](/studio/quick-fit).
- **BaroCSS Review:** Share read-only `.bcad` models, Before/After 3D diffs, and 2D HLR drawings with reviewers — see [BaroCSS Review](/studio/review).
- **AI Copilot & Variant Explorer:** Prompt directly on 3D faces with `⌘K` Spatial Pin or compare parallel worker variants — see [AI Copilot](/agent/) and [Generative Variant Explorer](/agent/variants).
- **Files, versions & branches:** Keep immutable snapshots, compare 3D diffs, and resolve branch merges — see [Files and projects](/studio/file-workflows).

## Deterministic editing & Design Health

Every command previews before mutating the document. The **Design Health** indicator in the top bar surfaces broken features or failed requirements immediately, and clicking an issue highlights the exact 3D entity with 1-click deterministic or AI-assisted repair.

Mass properties calculate asynchronously after fast display-mesh updates; the inspector shows `…` until exact B-Rep integration finishes (never `0` or stale numbers). For complete capability boundaries and typed refusal guarantees, see [Verification](/reference/verification) and [Limits](/reference/limits).

## Use Studio alongside the SDKs

- [@barocss/cad](/packages/cad/) — pure-TypeScript B-Rep & NURBS kernel.
- [@barocss/cad-model](/packages/cad-model/) — editable `.bcad` document model, assemblies, drawings & manufacturing.
- [@barocss/cad-react](/packages/cad-react/) — declarative JSX CAD DSL and React `<CadViewport />` / `<CadDrawing />` SDK.
- [@barocss/gpu](/packages/gpu/) & [@barocss/viewer](/packages/viewer/) — WebGPU renderer and embeddable review SDK.
- [Object API](/packages/api) — immutable fluent TypeScript facades over the kernel and document model.
