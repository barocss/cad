---
title: How BaroCSS CAD Compares
description: Engineering comparison of BaroCSS CAD against SolidCraft, Zoo Design Studio, Adam (CADAM), Tau, OwlCAD, Onshape, and FreeCAD across kernel architecture, 2D HLR drawings, AI workflows, robotics, and SDK embeddability.
---

# How BaroCSS CAD Compares

Modern browser and AI-native CAD tools solve very different parts of the hardware engineering stack. This page compares **BaroCSS CAD** against the leading emerging and established CAD platforms on factual architectural dimensions — including where another tool is the better fit.

## Architecture & Workflow Matrix

| Capability | BaroCSS CAD | SolidCraft | Zoo Design Studio | Adam / CADAM | Tau / OwlCAD | Onshape / FreeCAD |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Geometry Kernel** | **Pure TypeScript B-Rep & NURBS** (zero WASM) | Pure Rust (`SolidCore` B-Rep, WASM in browser) | Proprietary cloud/native B-Rep + KCL | OpenSCAD (CSG via WASM) + CAD plugins | Multi-kernel WASM (Replicad, Manifold, build123d) | Parasolid (cloud) / OCCT (desktop C++) |
| **Browser Startup** | **0 ms WASM** — instant JS/TS module load | WASM download + init (or native desktop app) | Cloud engine session / desktop app | OpenSCAD WASM worker | Kernel WASM workers | Cloud streaming / desktop install |
| **Modeling & Surfacing** | **Parametric B-Rep + Freeform Surfacing** (Patch, Ruled, Boundary Fill, Emboss) + **Mesh → Analytic B-Rep** + Enclosure/Joinery | Parametric B-Rep + timeline | B-Rep + KCL scripting | OpenSCAD CSG | Code-first parametric | Full commercial / OCCT B-Rep |
| **2D Engineering Drawings** | **Built-in exact 2D HLR** (4-view, Detail, Dimetric/Trimetric, Baseline/Ordinate, GD&T, Vector PDF/SVG/DXF) | Roadmap / basic export | Basic views / API focus | Plugin sync to host CAD | Basic / STL-3MF focus | Mature full drafting |
| **AI Editing Pattern** | **⌘K 3D Spatial Pin** + Floating Proposals + Parallel Variants + Visual Self-Check | MCP (`solidcraft-cli mcp`) + assistant panel | Zookeeper AI + KCL code-GUI sync | Text → OpenSCAD + deterministic sliders | Text → multi-kernel code | Third-party copilots (e.g., MecAgent) |
| **MCP / Agent Surface** | **132 typed actions** (`cad-mcp`, `cad-cli`, WebMCP) + L1–L4 guardrails | Built-in `solidcraft-cli mcp` | API + MCP paths | Web / Slack / IDE triggers | CLI / OwlCAD MCP | REST API / Python macros |
| **DFM & Manufacturing** | **Manufacture workspace** (WebGPU thickness/draft, Print, Sheet, Frame, Mould, CAM Beta) | STEP / IGES / STL / 3MF export | Mass properties + STEP/glTF | STEP / STL / BOM graph | 3D print checks (overhangs, watertight) | Full commercial / plugin CAM |
| **Hardware PR Review** | **BaroCSS Review** (3D/2D Before-After Diff, `checkSpec` Evidence, 2D HLR fallback) | Cloud version history | KCL Git diffs | PLM / BOM graph | Git code diffs | Built-in branching / external PDM |
| **Robotics & Sim2Real** | **Built-in URDF, MJCF, SDF, USD** + auto joint-tree + gravity torque | External conversion | External conversion | External conversion | External conversion | Plugins / manual export |
| **Embeddable Web SDK** | **`npm` packages** (`@barocss/cad`, `@barocss/cad-projection`, `<CadViewport />`, `<CadDrawing />`) | Rust crates / app | Hosted API / KCL | Open-source web app | Open-source web app | No client-side B-Rep SDK |
| **License & Lock-In** | **MIT Open Source**, local-first `.bcad` + OPFS | MIT / Apache-2.0 | Proprietary kernel / open client | Open-source CADAM / commercial Adam | Open-source | Commercial SaaS / LGPL |

## Five Architectural Differentiators

### 1. Zero-WASM Pure TypeScript B-Rep Kernel
Most browser CAD tools compile a C++ or Rust kernel (OpenCascade, OpenSCAD, or SolidCore) to a multi-megabyte WebAssembly binary. BaroCSS CAD implements analytic & NURBS B-Rep modeling, Booleans, rolling-ball fillets, exact planar arithmetic, hidden-line removal, and STEP AP242 export **directly in TypeScript**:
- No WASM memory heap limits, cross-boundary marshaling overhead, or multi-second cold-start downloads.
- Embeddable via standard `npm` imports in Vite, Next.js, Cloudflare Workers, Node.js, or React (`@barocss/cad`, `@barocss/cad-react/sdk`).
- Inspectable down to the algorithm: browse [77 interactive visualizers](/how/) running on the same kernel code.

### 2. Full 5-Workspace Pipeline (Not Just Part Generation)
Many Text-to-CAD tools stop at generating a single STL or parametric part. BaroCSS CAD covers the complete engineering loop inside one unified browser workspace:
- **Design** (parametric B-Rep, Quick-Fit sliders, SubD)
- **Assemble** (mates, clearance, kinematics, robotics URDF/MJCF)
- **Draw** (exact 2D HLR multi-view drawings, auto-dimensioning, GD&T, SVG/PDF/DXF)
- **Manufacture** (WebGPU wall-thickness & draft maps, Print, Sheet Metal, Frames, Mould, CAM Beta)
- **Render** (WebGPU PBR materials, shadows, saved cameras, turntables)

### 3. Spatial, Verifiable AI Copilot (Never Silent Hallucination)
Instead of regenerating triangle meshes on every prompt, BaroCSS CAD binds AI edits to exact B-Rep faces and persistent topology names (**TNP v2**):
- Click a face or edge, press **⌘K**, and review every structural proposal in the **Floating Proposal Review Bar** with **L1–L4 autonomy guardrails**.
- Spin up parallel candidates in the **Generative Variant Explorer** (`@barocss/cad-worker`) and compare mass, volume, and bounds before promoting a winner.
- Every invalid geometric operation raises one of [583 typed refusal codes](/reference/refusals) with deterministic recovery guidance rather than producing broken non-manifold geometry.

### 4. Pull-Request Style Hardware Review (`BaroCSS Review`)
Share read-only `.bcad` bundles with mechanical teammates or suppliers in [BaroCSS Review](/studio/review):
- Toggle **Before / After** proposal diffs with live volume, mass, and bounding-box deltas.
- Inspect live `checkSpec` requirements and SHA-256 **Release Evidence Packs**.
- Works even on non-WebGPU browsers (Firefox, Safari, VMs) via automatic **2D HLR interactive projection fallback**.

### 5. Native Robotics & Sim2Real Export
Mated assemblies decompose automatically into kinematic joint trees with live gravity holding-torque readouts and one-click **URDF, MJCF, SDF, and USD** export with revision-pinned `.source.json` provenance. See [Robotics & Export](/studio/robots).

## When Another Tool May Fit Better

We prefer honest boundaries over marketing claims:
- **Need a native offline Rust desktop binary today?** Check out **SolidCraft** (`tangency-labs/solidcraft`), which compiles natively with `wgpu` + `egui` for Windows, macOS, Linux, and FreeBSD.
- **Standardized on SolidWorks / NX / CATIA enterprise PLM?** A native desktop copilot like **MecAgent** or **Adam's** in-CAD plugins integrates directly into existing legacy feature trees.
- **Already authoring Python `build123d` or OpenSCAD scripts?** **Tau** and **CADAM** provide multi-kernel script environments tailored to those ecosystems.
- **Need decades-old enterprise surfacing, massive 10,000-part assemblies, or certified aerospace drafting?** **Onshape**, **SolidWorks**, or **FreeCAD** remain the established choice.

## Try It Yourself in 10 Seconds

- [Try Quick-Fit Live in Browser →](/studio/quick-fit)
- [Explore BaroCSS Review & 3D Diff →](/studio/review)
- [Explore Hardware Showcase →](/showcase/)
- [Read the 60-Second Quickstart →](/guide/getting-started)
