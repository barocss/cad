# BaroCSS CAM Single Pipeline Architecture (`#3741`)

## Canonical Engine Decision

BaroCSS standardizes on **`@barocss/cad-cae/cam`** as the single canonical 2.5D/3-axis CAM toolpath, simulation, machine-limit, and release-gate engine:

- **Canonical 2.5D/3-Axis Toolpaths (`packages/barocss-cad-cae/src/cam/`)**:
  - `cam-toolpath.ts`: `generateProfileToolpath2D`, `generatePocketToolpath2D`, `generateDrillToolpath`, `generateSurfaceLaceToolpath3D`, `simulateCutZMap`, `validateCamToolpathClearance`, `validateGCodeRapidClearance`, `emitGCode`.
  - `cam-operations-25d.ts`: `generateFaceToolpath2D`, `generateHelixBoreToolpath`, `generateDeburrToolpath`, `applyDogboneDressup`, `applyTabDressup`, `CamOperationError`.
  - `cam-pipeline.ts`: `buildCamJobFromFeatures`, `validateContourForOffset`.
  - `tool-library.ts`: `barocss-cam-tool-library-v1` & cutting-physics provenance (`#3745`).
  - `post-processor.ts`: `barocss-cam-post-config-v1` data-driven Fanuc/GRBL/LinuxCNC post-processor (`#3746`).
  - `machine-definition.ts`: `barocss-cam-machine-v1` machine limits & parser-only Vectric `.pp` converter (`#3750`).
  - `gcode-release-gate.ts`: `emitGatedGCode` & `verifyGCodeReleaseBinding` (`#3742`, `#3751`).

- **Document Feature Adapter (`packages/barocss-cad-model/src/machining/camPipeline.ts`)**:
  - Connects recognized `.bcad` machining features (`featuresOf`, `holesOf`, floor outlines, setup directions, stock envelope) into `buildCamJobFromFeatures` from `@barocss/cad-cae/cam`.
  - `camPreview()` in `packages/barocss-cad-model/src/machining/cam.ts` remains strictly a lightweight `NOT FOR PRODUCTION` outline preview for UI/SVG visualization.

- **Legacy Compatibility (`packages/barocss-cad-cae/src/geometry-cam/cam-toolpath.ts`)**:
  - Retained solely for backward-compatible island-avoidance/helical-entry callers in `./geometry-cam`; new features, MCP tools, and document pipelines must target `@barocss/cad-cae/cam`.
