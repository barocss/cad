# Changelog

All notable changes to the `@barocss/*` CAD SDK family and workspace are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) as detailed in [`VERSIONING.md`](VERSIONING.md).

## [0.2.0] - 2026-12-11

Milestone 2 SDK release expanding `barocss/cad` to **13 publishable MIT packages** (adding `@barocss/cad-model` and `@barocss/cad-cli`), pure-TypeScript Vector PDF & layered 2D DXF manufacturing drawing exporters, non-blocking Worker RPC, exact IGES 5.3 clamping, far-from-origin invariance, and automated public API surface checks.

### Added

- **13 Publishable MIT Packages (`+ @barocss/cad-model`, `+ @barocss/cad-cli`)** (`#3368`):
  - `@barocss/cad-model` — Publishable `.bcad` parametric document model, assemblies, drawings, engineering checks, and agent tools with full `dist/` ESM + `.d.ts` exports (zero `node:*` runtime imports, 11 domain barrels + wildcard subpaths).
  - `@barocss/cad-cli` — Publishable `barocss-cad` headless CLI (207 commands) and stdio JSON-RPC 2.0 MCP server (`barocss-cad-mcp`) running directly from packed tarballs with zero runtime `esbuild` dependency.
- **Native Pure-TS Vector PDF (`/pdf`) & Layered 2D DXF (`/dxf`) Drawing Export** (`#3360`, `#3365`):
  - `@barocss/cad-projection/pdf`: Zero-native-dependency PDF 1.4 vector sheet writer (`renderPdf`, `renderPdfBytes`) with exact `xref` byte offsets, ISO A4–A0 / ANSI A–D sheet sizes, ISO 5455 scales, ISO 128-30 projection symbols, hidden/centerline dash patterns, dimensions, BOM tables, and toggleable title block metadata (`partNumber`, `material`, `mass`, `author`, `organization`).
  - `@barocss/cad-projection/dxf`: Deterministic ASCII DXF 2000+ (`AC1015`) & R12 (`AC1009`) 2D drawing exporter with canonical CAD layers (`VISIBLE`, `HIDDEN`, `CENTER`, `DIM`, `SECTION_HATCH`, `BORDER`) and exact `CIRCLE`/`ARC`/`ELLIPSE` emission.
- **Non-Blocking `@barocss/cad/worker` RPC & Public API Surface Guard** (`#3361`, `#3367`):
  - Zero-`node:*` `createCadWorkerClient` / `createCadWorkerHandler` over standard `MessagePort` / Web `Worker` interfaces with `AbortSignal` cancellation (`ABORT_ERR`), progress callbacks, and structured `KernelError` serialization.
  - Automated `scripts/check-api-surface.mjs` snapshot check covering all 13 SDKs (143 subpaths) in CI.

### Fixed

- **Exact IGES 5.3 Unclamped B-Spline Clamping & Origin Invariance** (`#3366`, `#2168`):
  - Replaced destructive outer-knot overwrite in `iges-general-import.ts` with exact Boehm knot insertion, interior knot multiplicity pruning (`> degree`), and standalone surface DE label preservation.
  - Added centroid-shift origin invariance to `fitSetbackG1Patch` (`setback-fit.ts`) and `fairSurface` (`class-a-surfacing.ts`), eliminating far-from-origin millimeter drift.
  - Switched `brep-tessellate.ts` `surfaceTriangles` UV seed grid from fixed `25×25` to directional adaptive density.
- **Cross-Platform Release & Quality Hardening** (`#3364`):
  - Replaced all 14 hardcoded macOS evidence paths across `packages/barocss-cad/scripts/` with `os.tmpdir()` / `BAROCSS_EVIDENCE_DIR` and re-enabled Linux `test:consumer` in `release.yml`.
  - Unified all 25 missing refusal codes + 4 IGES codes in `CAD_REFUSAL_CODES`, made `ComputeJobCancelledError` extend `KernelError` (`ABORT_ERR`), and resolved all 42 `@barocss/cad` ESLint errors (0 errors, 0 warnings).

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
