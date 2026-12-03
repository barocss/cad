---
title: Browser Support, Privacy & FAQ
description: WebGPU vs WebGL2 vs 2D HLR browser support matrix, local-first storage and privacy guarantees, end-to-end recipes, and troubleshooting common refusals.
---

# Browser Support, Privacy & FAQ

## Browser Compatibility Matrix

BaroCSS CAD runs **100% client-side in your browser** with zero WebAssembly download. Graphics rendering adapts automatically to each browser's capabilities:

| Browser / Environment | CAD Studio (`Design`, `Assemble`, `Draw`, `Manufacture`) | Studio `Render` Workspace (PBR / Path Tracing) | BaroCSS Review (`.bcad` PR Diff) |
| :--- | :--- | :--- | :--- |
| **Chrome / Edge / Arc / Brave** (Desktop, WebGPU enabled) | **Full WebGPU** (GPU thickness/draft/Zebra maps + shadows) | **Full WebGPU** (PBR + Path Tracing + Render Compare) | **3D WebGPU** + 2D HLR inspector |
| **Firefox** (Desktop) | **WebGL2 automatic fallback** (full parametric B-Rep + Draw) | Notice shown (WebGPU required for path tracing) | **Interactive 2D HLR Fallback** (`Iso` / `Front` / `Top` / `Right` / `4-View` + Proposal Diff + Quick-Fit) |
| **Safari / WebKit** (macOS / iPadOS) | **WebGL2 automatic fallback** | WebGPU when enabled in Safari | **Interactive 2D HLR Fallback** (or 3D when WebGPU enabled) |
| **Headless / Remote VM / Software GPU** | **WebGL2 (`?renderer=webgl2`)** | Unavailable | **Interactive 2D HLR Fallback** |

> **Tip:** If a workstation GPU blocklist prevents WebGPU initialization, open Studio with `?renderer=webgl2` to switch cleanly to WebGL2.

## Local-First Storage, Reliability & Privacy

- **Zero mandatory cloud account.** Design parts, generate 2D engineering drawings, inspect DFM maps, and export STEP, 3MF, STL, DXF, URDF, or MJCF without signing up.
- **Local browser persistence & save guard.** Local projects and version history are stored in your browser's private file storage with crash recovery, save round-trip verification, and dirty-state protection if a save is cancelled. See [Projects, Versions & Release Evidence](/studio/projects).
- **Resilient long operations & GPU recovery.** Heavy evaluations run on a cancelable progress pipeline, lost graphics contexts recover automatically without losing document edits, and large assemblies stay responsive with virtualized outliner trees.
- **Ephemeral embedded previews.** Embedded Quick-Fit previews run in isolated sessions so experimenting on a webpage never touches your saved Studio workspace.
- **Bring your own AI key or local agent.** Use your own API key directly in the browser, or connect local coding agents over MCP without uploading proprietary `.bcad` files to third-party CAD servers.

## End-to-End Workflow Recipes

1. **Bracket from Sketch to Approved Release (10 min)**
   - Build and constrain the part in [60-Second Quickstart](/guide/getting-started) and [Modeling Workflow](/studio/modeling)
   - Iterate with [⌘K 3D Spatial Pin & Variant Explorer](/agent/variants)
   - Generate a 4-view sheet in [Drawings Workflow](/studio/drawing-workflows)
   - Share and sign off in [BaroCSS Review](/studio/review) with a signed [Release Evidence Pack](/studio/projects)
2. **Robotic Mechanism to MuJoCo & ROS 2**
   - Mate links in [Assemblies & Mates](/studio/assemblies)
   - Inspect kinematic joint trees, clearance sweeps, and gravity holding torque in [Robotics & Export](/studio/robots)
   - Export URDF, MJCF, SDF, or USD with revision-pinned source records
3. **Build Your Own CAD Web App or Agent Integration**
   - Explore the TypeScript & React libraries in [SDK & API](/packages/cad/)
   - Embed Quick-Fit or BaroCSS Review in 5 lines of HTML via [Embedding & Self-Hosting](/guide/embedding)

## Troubleshooting Common Refusals

BaroCSS CAD follows a strict **"Correct or Refused"** contract — invalid geometry raises a clear typed refusal with recovery guidance instead of silently returning a broken mesh.

| Symptom / Code | Why It Happened | Fastest Fix |
| :--- | :--- | :--- |
| `FILLET_RADIUS` / `FILLET_CONFLICT` | Fillet radius exceeds the adjacent face width or collides with a nearby hole or edge | Reduce the fillet radius below half the narrowest adjacent face, or reorder the hole after the fillet |
| `SKETCH_OVERLAP` / `PROFILE_OPEN` | Self-intersecting sketch curves or an unclosed contour loop | Trim overlapping segments and close endpoints; place nested islands inside a hole in a separate sketch |
| `MATE_CONTRADICTION` / `MATE_FACES` | Two mates demand conflicting positions or incompatible face kinds were paired | Inspect the coupled DOF contradiction callout in the Mates panel, flip orientation, or relax one redundant constraint |
| `MOUNT_RANGE` / `MOUNT_FACE` | Motor/servo mount extends past the plate edge or target face is not planar and axis-aligned | Widen the plate parameter or pick a flat ±X/±Y/±Z face |
| `WEBGPU_UNAVAILABLE` / `NO_ADAPTER` | Browser lacks a hardware WebGPU adapter | Use `?renderer=webgl2` in Studio; BaroCSS Review automatically renders in interactive 2D HLR mode |

For the complete searchable refusal index, see [Refusal Codes](/reference/refusals). For explicit boundaries, see [Capability Boundaries](/reference/limits).
