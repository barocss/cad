# BaroCSS Review

**BaroCSS Review** (`apps/cad-viewer`) is the standalone read-only review application built on `@barocss/cad-react/sdk`, `@barocss/viewer`, and `@barocss/gpu`. Share `.bcad` Studio documents and approval evidence bundles so teammates, mechanical leads, and manufacturing partners can inspect geometry and approve changes without modifying source files.

## Start BaroCSS Review

From the repository root:

```bash
pnpm dev:viewer
```

Open `http://127.0.0.1:53032` in a desktop browser with WebGPU (or WebGL2 fallback), or launch the embedded preview below when served from a unified static build:

<ReviewEmbed />

## What reviewers can inspect

- **3D B-Rep & assembly viewport (`<CadViewport />`):** Orbit, section, measure point-to-point distances, toggle visibility, and inspect multi-body Studio `.bcad` documents, STEP/IGES assemblies, and saved review camera states.
- **Proposal Before/After Diff Inspector:** Toggle between baseline and proposed geometry, inspect exact volume, mass, and bounding-box deltas, review omitted or left-out features, and verify revision provenance.
- **Interactive 2D HLR Drawing Panel (`<CadDrawing />`):** Inspect exact hidden-line-removed orthographic drawings alongside the 3D view. Clicking projected curves or annotations cross-highlights matching geometry in the inspector via semantic SVG hit callbacks.
- **Approval Evidence & Requirements (`checkSpec`):** Review live pass/fail/unknown engineering checks, design brief requirements, and manufacturing notes attached to the bundle.
- **Non-mutating Quick-Fit preview:** Test parameter adjustments interactively in read-only mode to verify tolerances or fit before requesting edits.
- **Open in Studio handoff:** Package the reviewed `.bcad` document and jump straight into [CAD Studio](/studio/) when edits are needed.

## Embedding Review in your own app

BaroCSS Review is built entirely on public workspace SDKs:

- Use [@barocss/cad-react](/packages/cad-react/) (`/sdk`) for `<CadViewport />` and `<CadDrawing />` React components.
- Use [@barocss/viewer](/packages/viewer/) for framework-agnostic camera, visibility, selection, and `ViewerReviewStateV1` JSON snapshot persistence.
