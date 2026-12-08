# Studio

BaroCSS CAD Studio is the browser application for parametric B-Rep modeling, AI-assisted design, kinematic assemblies, 2D engineering drawings, DFM inspection, and WebGPU rendering.

Start with the [60-Second Quickstart](/guide/getting-started) or read the [Tour & 5-Workspace IA](/studio/tour) for shortcuts and layout details.

![BaroCSS CAD Studio viewport with a parametric part and inspector dock](/shots/home/studio.jpg)

## Five task-intent workspaces

Studio organizes every CAD task into five focused workspaces in the top bar, paired with a clean 3-panel layout (`Tree` / `Specs` / `Versions` on the left, viewport in the centre, inspector on the right):

| Workspace | Purpose | Start here |
| --- | --- | --- |
| **Design** | 8-tab Design Ribbon (**Solid**, **Surface**, **Sheet**, **Plastic**, **Parts**, **Mesh**, **Frames**, **SubD**), parameters & **Variants** (<kbd>⌥V</kbd>) | [Modeling](/studio/modeling) · [Domain quick-starts](/studio/modeling/domain-quickstarts) |
| **Assemble** | Place parts, mates, interference clearance & kinematic robots | [Assemblies and robots](/studio/assembly-workflows) |
| **Draw** | Exact 2D HLR sheets, 6-flyout tools, auto-dimensions & GD&T | [Drawings and manufacturing](/studio/drawing-workflows) |
| **Manufacture** | Consolidated `Print`, `Sheet`, `Frame`, `Mould`, `CAM` (Beta) & `Cost` checks, Slicer Handoff, BOM & Shop Rows | [Manufacturing](/studio/manufacturing) |
| **Simulate** | Live 3D Structural FEA (Von Mises, Safety Factor, Displacement) & Digital Twin IoT binding | [Simulate: FEA & Digital Twin](/studio/simulate) |
| **Render** | Real-time WebGPU PBR materials, lighting, cameras & turntable stills | [Display and rendering](/studio/display-workflows) |

### All 8 modeling domains directly on the ribbon

All specialized vertical toolsets (**Frames**, **SubD**, **Sheet**, **Plastic**, **Parts**, **Mesh**, **Surface**, **Solid**) appear directly in the Design ribbon with no hidden opt-in switches. Catalog-backed commands (**Pulley**, **Sprocket**, **Coupling**, **Bearing**, **Fastener**, **O-ring gland**, **Connector opening**) offer 1-click starter estimates in **Library** (**Load all starter samples**) or directly from their prerequisite notice.

## Companion workflows

- **Quick-Fit & Casual Studio:** Tune exposed parameters with live sliders and shareable `?mode=quickfit` URLs — see [Quick-Fit & Casual Studio](/studio/quick-fit).
- **BaroCSS Review:** Share read-only `.bcad` models, Before/After 3D diffs, and 2D HLR drawings with reviewers — see [BaroCSS Review](/studio/review).
- **AI Copilot & Variant Explorer:** Prompt directly on 3D faces with `⌘K` Spatial Pin or compare parallel worker variants — see [AI Copilot](/agent/) and [Generative Variant Explorer](/agent/variants).
- **Files, versions & branches:** Keep immutable snapshots, compare 3D diffs, and resolve branch merges — see [Files and projects](/studio/file-workflows).

## Deterministic editing & Design Health

Every command previews before mutating the document. The **Design Health** indicator in the top bar surfaces broken features or failed requirements immediately, and clicking an issue highlights the exact 3D entity with 1-click deterministic or AI-assisted repair.

Mass properties calculate asynchronously after fast display-mesh updates; the inspector shows `…` until exact B-Rep integration finishes (never `0` or stale numbers). For complete capability boundaries and typed refusal guarantees, see [Verification](/reference/verification) and [Limits](/reference/limits).

## For developers

Building your own 3D web configurator, CAD pipeline, or AI agent integration? Explore the modular TypeScript libraries, React viewport components, headless CLI, and MCP server in [SDK & API](/packages/cad/) and [Embedding & Self-Hosting](/guide/embedding).
