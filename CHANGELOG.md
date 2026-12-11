# Changelog

All notable changes to the `@barocss/*` CAD SDK family and workspace are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) as detailed in [`VERSIONING.md`](VERSIONING.md).

## [0.1.0] - 2026-12-11

First official SemVer release across all **11 publishable MIT SDK packages**, graduating from `0.0.0` development manifests with verified npm tarball packing, consumer smoke tests, empirical kernel benchmarks, and automated GitHub Release + npm OIDC Trusted Publishing workflows.

### Published MIT SDK Packages (`0.1.0`)

- `@barocss/cad` — Pure-TypeScript exact B-Rep & NURBS solid/surface kernel (zero WASM)
- `@barocss/cad-frames` — Structural frames, weldments, standard section tables, gussets & cut lists
- `@barocss/cad-sheet` — Sheet-metal flanges/hems/jogs, K-factor flat-pattern DXF unfolding & nesting
- `@barocss/cad-parts` — Standard mechanical parts (gears, drives, shafts, bearings, springs, cams, ISO 286 fits)
- `@barocss/cad-cae` — FEA, thermal/CFD, 3/5-axis CAM, DFM, mold, tolerance & robotics solvers
- `@barocss/cad-interop` — Three.js / Babylon.js / Pixi3D adapters, GLB/packet codecs, KiCad PCB & STEP healing
- `@barocss/cad-projection` — Deterministic headless 2D HLR vector SVG & CPU PNG technical drawing projection
- `@barocss/physics` — Bounded fixed-step engineering physics checks
- `@barocss/gpu` — WebGPU PBR renderer, MatCap shading, shadows & DFM compute analyses
- `@barocss/viewer` — Framework-agnostic CAD review viewport, selection, inspection & snapshots
- `@barocss/cad-react` — Declarative JSX CAD modeling with `<CadViewport />` & `<CadDrawing />`

### Added

- **CAD Exchange — ASCII DXF R12/2000+ Importer** (`#3224`): Parses `LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE`, `POLYLINE`/`VERTEX`, `SPLINE`, `ELLIPSE`, `INSERT`/`BLOCK` transforms, and layers into clean 2D sketch loops with Studio drag-and-drop & auto-extrude support (`#3330`).
- **CAD Exchange — General IGES 5.3 Importer** (`#3220`): Imports Trimmed Parametric Surfaces (`142`/`144`), Manifold Solid B-Rep Objects (`186`), Transformation Matrices (`124`), and analytic curves/surfaces into exact B-Rep solids and Studio workflows.
- **Fillet, Chamfer & Shell Expansion** (`#3227`):
  - Translational chamfers (`equal`, `d1/d2`, `distance+angle`, convex & concave) on straight `plane × cylinder` and `cylinder × cylinder` edges.
  - General B-Rep shell fallback expanding shelling to partial-turn straight-profile revolves, swept elbows/tubes with profile holes & side openings, curved side walls, and multi-slab filleted solids.
  - Published capability matrix in [`packages/barocss-cad/docs/fillet-shell-capabilities.md`](packages/barocss-cad/docs/fillet-shell-capabilities.md).
- **General Boolean Conformance & RB Fuzz Corpus** (`#3225`):
  - 8 analytical conformance fixtures (`packages/barocss-cad/conformance/rb5-boolean/`) covering coplanar overlap/abutment, tilted coplanar subtraction, oblique Steinmetz cylinders, partial penetration, internal tangency, Viviani sphere-cylinder intersection, and coincident freeform NURBS sub-patch subtraction.
  - 6 committed RB fuzz fixtures (`fuzz-3225-*`) + `degenerateBooleanCaseOf` generator and capability contract in [`packages/barocss-cad/docs/boolean-capabilities.md`](packages/barocss-cad/docs/boolean-capabilities.md).
- **Empirical Kernel Benchmarks & Oracle Report** (`#3228`): Published reproducible benchmarks in [`packages/barocss-cad/BENCHMARKS.md`](packages/barocss-cad/BENCHMARKS.md) — **4/4 core throughput targets PASS**, **94/94 curved-Boolean oracles PASS** (`max rel err 2.65e-8`), and **7/7 STEP roundtrip checks PASS**.
- **Release Infrastructure & SemVer Policy** (`#3229`, `#3332`):
  - Added [`VERSIONING.md`](VERSIONING.md) and [`CHANGELOG.md`](CHANGELOG.md).
  - Hardened `scripts/check-release-pack.mjs` and `scripts/release-notes.mjs` to enforce lockstep non-`0.0.0` SemVer, zero `workspace:*` leaks, zero `node:*` browser-runtime imports, zero `src/` leaks, and release tag parity.
  - Added path-filtered affected CI lanes (`scripts/ci-affected.mjs`) to skip unrelated runners (`#3338`).

### Performance

- **12-Edge Box Fillet (`5.8×` faster)** (`#3227`): Reduced `box-fillet-12-edges` from `935.5 ms` to `272.5 ms` cold (`161.0 ms` warmed, `-82.8%`) via zero-allocation `CurveEval2.into` evaluators, cached canonical orthogonal corner tool templates, O(1) linear edge reach, and conservative AABB half-space culling on `plane × sphere` cuts.

### Fixed

- **Coincident Freeform NURBS Sub-Patch Booleans** (`#3225`): Replaced symmetric sample-only coincidence checks in `analytic-boolean.ts` with asymmetric 2D non-collinear `overlapOn` detection so small coincident NURBS sub-patches lying strictly between a host face's 5×5 sample grid stations cut cleanly with exact volume conservation (`1e-6`).
- **Release Packaging Hygiene** (`#3332`): Removed stale private dependencies, verified all 11 SDK tarballs pack cleanly with valid `dist/` export targets, and aligned `CAD_KERNEL_VERSION` with `@barocss/cad` `0.1.0`.
