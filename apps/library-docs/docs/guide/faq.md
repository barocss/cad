---
title: Browser Support, Privacy & FAQ
description: WebGPU vs WebGL2 vs 2D HLR browser support matrix, local-first OPFS storage and privacy guarantees, end-to-end recipes, and troubleshooting common refusals.
---

# Browser Support, Privacy & FAQ

## Browser Compatibility Matrix

BaroCSS CAD runs **100% client-side in pure TypeScript** (zero WebAssembly). Graphics rendering adapts gracefully to each browser's capabilities:

| Browser / Environment | CAD Studio (`Design`, `Assemble`, `Draw`, `Manufacture`) | Studio `Render` Workspace (PBR / Path Tracing) | BaroCSS Review (`.bcad` PR Diff) | Live TS Kernel (`@barocss/cad/api`) |
| :--- | :--- | :--- | :--- | :--- |
| **Chrome / Edge / Arc / Brave** (Desktop, WebGPU enabled) | **Full WebGPU** (GPU thickness/draft maps + shadows) | **Full WebGPU** (PBR + Path Tracing) | **3D WebGPU** + 2D HLR inspector | Full client-side B-Rep + STEP |
| **Firefox** (Desktop) | **WebGL2 automatic fallback** (full parametric B-Rep + Draw) | Notice shown (WebGPU required for path tracing) | **Interactive 2D HLR Fallback** (`Iso`/`Front`/`Top`/`Right`/`4-View` + Proposal Diff + Quick-Fit) | Full client-side B-Rep + STEP |
| **Safari / WebKit** (macOS / iPadOS) | **WebGL2 automatic fallback** | WebGPU when enabled in Safari | **Interactive 2D HLR Fallback** (or 3D when WebGPU enabled) | Full client-side B-Rep + STEP |
| **Headless / Remote VM / Software GPU** | **WebGL2 (`?renderer=webgl2`)** | Unavailable | **Interactive 2D HLR Fallback** | Full client-side B-Rep + STEP |

> **Tip:** If a corporate GPU blocklist exposes `navigator.gpu` without a usable adapter, open Studio with `?renderer=webgl2` — `StudioEmbed` already probes `navigator.gpu.requestAdapter()` automatically before booting the iframe.

## Local-First Storage & Privacy

- **Zero mandatory cloud account.** You can design, run 2D HLR drawings, inspect DFM maps, and export STEP/3MF/STL/DXF/URDF/MJCF without signing up.
- **OPFS WAL persistence & save round-trip guard.** Local projects and version history are stored in your browser's Origin Private File System (OPFS) with write-ahead logging (WAL), save round-trip verification, and dirty-state preservation if a local save is cancelled or unconfirmed. See [Projects, Versions & Release Evidence](/studio/projects).
- **Resilient long operations & GPU recovery.** Heavy evaluations run on a cancelable progress pipeline (`CadOperationAbortError` extends `BarocssError`), WebGPU/WebGL lost-device recovery restores the scene automatically without losing document edits, and large models benefit from virtualized outliner trees and optimized tessellation/BVH picking.
- **Ephemeral embeds.** Embedded previews (`?embed=1`) run in an ephemeral session so experimenting on a docs page or partner site never touches your local Studio documents.
- **Bring your own AI key or local MCP.** The Browser AI Runner supports provider-agnostic API endpoints, and `cad-mcp` connects directly to local Claude Code / Cursor / Codex sessions over stdio without uploading proprietary `.bcad` files to third-party CAD servers.

## End-to-End Cookbook Recipes

Choose the workflow that matches what you are shipping today:

1. **Bracket from Sketch to Approved Release (10 min)**
   - Build & constrain the part in [60-Second Quickstart](/guide/getting-started) and [Modeling Workflow](/studio/modeling)
   - Iterate with [⌘K 3D Spatial Pin & Variant Explorer](/agent/variants)
   - Generate a 4-view sheet in [Drawings Workflow](/studio/drawing-workflows)
   - Share & sign off in [BaroCSS Review](/studio/review) with a SHA-256 [Release Evidence Pack](/studio/projects)
2. **Robotic Mechanism to MuJoCo & ROS 2**
   - Mate links in [Assemblies & Mates](/studio/assemblies)
   - Inspect kinematic joint trees, clearance sweeps, and gravity holding torque in [Robotics & Export](/studio/robots)
   - Export URDF, MJCF, SDF, or USD with revision-pinned `.source.json` records
3. **Embed Pure-TS CAD inside Your React / Three.js App**
   - Evaluate B-Rep off-thread with [`@barocss/cad-worker`](/packages/cad-worker/)
   - Mount `<CadViewport />` & `<CadDrawing />` via [`@barocss/cad-react/sdk`](/packages/cad-react/sdk), or push directly to Three.js / Babylon.js / Pixi3D via [`@barocss/cad-interop`](/packages/cad-interop/)
   - Or embed the full Quick-Fit configurator in 5 lines of HTML via [Embedding & Self-Hosting](/guide/embedding)

## Troubleshooting Common Refusals

BaroCSS CAD follows a strict **"Correct or Refused"** contract — invalid geometry raises one of [583 typed refusal codes](/reference/refusals) instead of returning a broken non-manifold mesh.

| Symptom / Code | Why It Happened | Fastest Fix |
| :--- | :--- | :--- |
| `FILLET_RADIUS` / `FILLET_CONFLICT` | Rolling-ball fillet radius exceeds the adjacent face width or collides with a nearby hole/edge | Reduce fillet radius below half the narrowest adjacent face, or reorder the hole feature *after* the fillet |
| `SKETCH_OVERLAP` / `PROFILE_OPEN` | Self-intersecting sketch curves or an unclosed contour loop | Trim overlapping segments and close endpoints; put nested islands inside a hole in a separate sketch |
| `MATE_CONTRADICTION` / `MATE_FACES` | Two mates demand conflicting positions/orientations, or incompatible face kinds were paired | Check the coupled DOF contradiction callout in the Mates panel, flip mate orientation, or relax one redundant constraint |
| `MOUNT_RANGE` / `MOUNT_FACE` | Motor/servo mount extends past the plate edge or target face is not planar & axis-aligned | Widen the plate parameter or pick a flat ±X/±Y/±Z face |
| `WEBGPU_UNAVAILABLE` / `NO_ADAPTER` | Browser lacks a hardware WebGPU adapter | Use `?renderer=webgl2` in Studio; BaroCSS Review automatically renders in interactive 2D HLR mode |

For the full searchable index of all 583 error codes, see [Refusals Reference](/reference/refusals). For explicit feature limits, see [Capability Boundaries](/reference/limits).
