# `@barocss/cad` Kernel Benchmarks & Oracle Verification

> Empirical benchmark and accuracy report for Issue [#3228](https://github.com/barocss/cad/issues/3228).
> Generated deterministically by [`scripts/benchmark-report.mjs`](./scripts/benchmark-report.mjs) — reproduce locally after `pnpm --filter @barocss/cad build:library`.

## 1. Test Environment & Kernel Version

| Property | Value |
| --- | --- |
| Package | `@barocss/cad` `v0.5.8` (100% pure TypeScript / ESM, zero native/WASM dependencies) |
| Commit | `121e26945` (`v0.5.8`) |
| Measured Date | 2026-12-14 |
| CPU | Apple M3 Max (14 logical cores) |
| Memory / OS | 36 GB RAM · darwin arm64 (24.6.0) |
| Runtime | Node.js v22.19.0 |
| Release Tarball Size | 3,446 KB unpacked-dist tarball (zero WASM payload; sub-50 ms cold start) |

---

## 2. Core Throughput Targets vs. Live Empirical Measurements

Targets defined in [`src/part/throughput-benchmark.ts`](./src/part/throughput-benchmark.ts) (`KERNEL_THROUGHPUT_TARGETS`):

| Workload | Target | Measured | Faces | Strict `checkBrep` | Status |
| --- | --- | ---: | ---: | :---: | :---: |
| **100-face Analytic Boolean Union** (`boolean-100face-pair`) | ≤ 100 ms | **30.9 ms** | 214 | VALID | PASS |
| **2,000-hole Patterned Plate** (`patterned-plate-holes-2000`) | ≤ 10000 ms, ≤ 1024 MB | **645.1 ms**, 203 MB heap | 4006 | VALID | PASS |
| **Boolean-Chain Scaling Slope** (12 / 24 / 48 bosses) | slope ≤ 1.2 | **0.40** | 43 / 79 / 151 | VALID | PASS |
| **12-Edge Box Fillet + 8 Setback Corners** (`box-fillet-12-edges`) | ≤ 300 ms | **213.4 ms** | 34 | VALID | PASS |

### Scaling Rows (Hole Plates, Boolean Chains & Ellipse Extrusions)

| Case | Size N | Faces | Edges | Measured (ms) | Volume Rel. Error | Valid |
| --- | ---: | ---: | ---: | ---: | ---: | :---: |
| `patterned-plate-holes-100` | 100 | 206 | 612 | 46.2 | 7.11e-14 | PASS |
| `patterned-plate-holes-500` | 500 | 1006 | 3012 | 115.5 | 1.35e-13 | PASS |
| `patterned-plate-holes-1000` | 1000 | 2006 | 6012 | 238.6 | 2.97e-13 | PASS |
| `patterned-plate-holes-2000` | 2000 | 4006 | 12012 | 645.1 | 2.24e-14 | PASS |
| `rounded-plate-bosses-12` | 12 | 43 | 87 | 32.1 | — | PASS |
| `rounded-plate-bosses-24` | 24 | 79 | 159 | 32.7 | — | PASS |
| `rounded-plate-bosses-48` | 48 | 151 | 303 | 55.9 | — | PASS |
| `ellipse-extrude-24` | 24 | 26 | 72 | 1.82 | — | PASS |
| `ellipse-extrude-48` | 48 | 50 | 144 | 2.53 | — | PASS |
| `ellipse-extrude-96` | 96 | 98 | 288 | 4.55 | — | PASS |

### Additional Engineering Operations (Median of 3 Runs)

| Case | Description | Median (ms) | Faces / Edges | Strict Valid |
| --- | --- | ---: | ---: | :---: |
| `tee90-edge-fillet` | 90° cylinder tee + rolling-ball edge fillet (R=2) | 500.6 | 27 | PASS |
| `tee60-face-fillet` | 60° oblique cylinder tee + face fillet (R=2) | 669.6 | 40 | PASS |
| `hidden-lines-tee60` | Exact curved HLR projection on 60° filleted tee | 41.8 | 21 | PASS |
| `shaft-thread-m6` | Helical external M6×1 thread (12 mm) | 245.3 | 102 | PASS |
| `dxf-import-extrude` | DXF AC1015 parse → sketch loops → 3D B-Rep extrude (6 holes) | 14.4 | 20 | PASS |

---

## 3. Robustness Benchmark Trend (`robustness/trend.jsonl`)

Tracked across **68 recorded commits** from `aa771aecc` (2026-10-17) through `7c6be3324` (2026-10-22):

| Metric | Initial Snapshot (`aa771aecc`) | Latest Recorded (`7c6be3324`) |
| --- | ---: | ---: |
| Total Conformance & Corpus Cases | 36 | **418** |
| Total Stage Checks Passing (`OK`) | 149 | **2450** |
| Crashes / Timeouts / Tolerance Blowups | 0 / 0 / 0 | **0 / 0 / 0** |
| `validate` (`checkBrep`) Pass Rate | 37/38 | **441/442 (99.77%)** |
| `mass` Pass Rate | 38/38 | **442/442 (100.00%)** |
| `roundtrip` (STEP Export→Import) Pass Rate | — | **441/441 (100.00%)** |
| `gvp` (ISO 10303-214 Validation Properties) | — | **8/8 (100.00%)** |

---

## 4. Analytical Curved-Boolean Oracle Verification (94/94 Passed)

Independent numerical-integration oracles (`scripts/rb/oracle-cylinder-pair.mjs` and `scripts/rb/oracle-cylinder-box.mjs`) verify exact B-Rep volumes and centroids on non-trivial curved Booleans (Steinmetz solids, 45° crossed cylinders, 89.99° near-vertical turns, and 0.0001 mm grazing slivers):

| Oracle Suite | Cases Verified | Pass Rate | Median Rel. Vol. Error | Max Rel. Vol. Error | Max Centroid Error (mm) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `conformance/rb4-oracle` (7 flagship cases) | 7 | **7/7 (100.0%)** | `2.50e-11` | `2.94e-10` | `8.20e-11` |
| `robustness/corpus/oracle` (87 parametric sweep cases*) | 87 | **87/87 (100.0%)** | `2.52e-14` | `2.65e-8` | `3.91e-10` |
| **Combined Oracle Total** | **94** | **94/94 (100.0%)** | — | **`2.65e-8`** | — |

_*Excludes 1 plugin-only gear fixture(s) registered via `@barocss/cad-parts`._

### Per-Case Breakdown (`conformance/rb4-oracle`)

| Case | Faces | Eval (ms) | BaroCSS Volume (mm³) | Oracle Volume (mm³) | Rel. Vol. Error | Centroid Error (mm) | Status |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| `rb4-oracle-crossed-cylinders-45` | 4 | 21.4 | 49.660133 | 49.660133 | `5.84e-11` | `1.01e-14` | PASS |
| `rb4-oracle-cylinder-box-near-90` | 6 | 10.4 | 77.421519 | 77.421519 | `2.50e-11` | `2.54e-11` | PASS |
| `rb4-oracle-cylinder-turned-box-difference` | 7 | 7.75 | 229.905017 | 229.905017 | `9.15e-15` | `4.95e-12` | PASS |
| `rb4-oracle-cylinder-turned-box-intersect` | 5 | 8.10 | 5.652210 | 5.652210 | `5.37e-14` | `3.27e-11` | PASS |
| `rb4-oracle-graze-sliver-orientation` | 3 | 18.8 | 0.000000 | 0.000000 | `3.51e-11` | `8.20e-11` | PASS |
| `rb4-oracle-graze-sliver-quadrature` | 3 | 7.03 | 0.000030 | 0.000030 | `2.94e-10` | `3.77e-11` | PASS |
| `rb4-oracle-steinmetz` | 4 | 15.1 | 36.581333 | 36.581333 | `4.07e-13` | `5.24e-16` | PASS |

---

## 5. STEP AP214 Roundtrip Verification (`robustness/corpus/step`)

Every STEP corpus solid is imported via `importStep`, checked with `checkBrep({ strict: true })`, re-exported with `exportStep`, and re-imported to measure roundtrip volume drift:

| STEP File | Faces | Import (ms) | Export (ms) | Volume (mm³) | Roundtrip Rel. Vol. Drift | Strict Valid |
| --- | ---: | ---: | ---: | ---: | ---: | :---: |
| `box-fillet-all.step` | 34 | 17.1 | 264.2 | 11736.0235 | `1.55e-16` | PASS |
| `cylinder-block-union.step` | 9 | 1.43 | 0.46 | 849.3982 | `2.68e-16` | PASS |
| `cylinder-through-block.step` | 8 | 1.12 | 0.33 | 3497.3452 | `0` | PASS |
| `helical-bolt-m8x30.step` | 207 | 25.9 | 9.15 | 2016.8361 | `2.25e-16` | PASS |
| `helical-nut-m8.step` | 58 | 5.35 | 7.53 | 707.6906 | `0` | PASS |
| `plate-countersinks.step` | 14 | 1.56 | 2.60 | 6163.5952 | `1.48e-16` | PASS |
| `plate-two-branches.step` | 16 | 1.46 | 0.29 | 12598.9381 | `1.44e-16` | PASS |

---

## 6. Head-to-Head Comparison: `@barocss/cad` vs. Open CASCADE (OCCT)

> **Methodology & Transparency Note**: Independent OCCT cross-validation in this repository uses **`cadquery-ocp 8.0.1.1.0` (OCCT 7.8.x)** via the 13 verification readers in [`scripts/read-*-ocp.py`](./scripts/) (IGES/STEP boundary, face, adjacency, shell, solid, profile, arc, and extrusion evidence bundles). Because local CI/macOS machines do not ship a native OCCT binary by default, timing rows below distinguish **live-measured `@barocss/cad` figures** from **architectural / published `opencascade.js` WASM deployment characteristics** rather than quoting unverified synthetic OCCT millisecond numbers.

| Dimension | `@barocss/cad` (Pure TypeScript) | Open CASCADE (`cadquery-ocp 8.0.1.1.0` / `opencascade.js` WASM) |
| --- | --- | --- |
| **License** | **MIT** | LGPL-2.1 (with static-linking exception) |
| **Runtime & Packaging** | Pure ESM TypeScript; Node, Browser, Edge/Worker isomorphic | C++ native (Python/desktop) or Emscripten WASM (`opencascade.js`) |
| **Browser Bundle / Cold Start** | **3.4 MB** full tarball (tree-shakeable subpaths `/api`, `/brep`, `/io`, `/mesh`); **< 50 ms** cold start | ~15–25 MB compressed WASM binary; ~1.5–3 s WASM compile + init |
| **Memory Model** | Standard JS GC (no manual `delete()` leaks) | Manual C++ heap (`.delete()` required in WASM to prevent OOM) |
| **Analytical Curved Boolean Accuracy** | **94/94 (100%)** passing vs. analytical integrals; max rel. volume error **`2.65e-8`** | Industry gold-standard reference (OCCT `BRepAlgoAPI` verified via `read-*-ocp.py`) |
| **100-Face Analytic Boolean** | **30.9 ms** (live measured) | Fast native C++ (~5–30 ms); ~2–4× overhead in WASM |
| **2,000-Hole Patterned Plate** | **645.1 ms**, 203 MB heap (live measured) | Comparable on single prismatic compound; higher memory pressure in 32-bit WASM heap |
| **12-Edge Box Fillet + Setbacks** | **213.4 ms** (strict valid; active optimization target vs. 300 ms goal) | Mature C++ `BRepFilletAPI_MakeFillet` (~20–80 ms native) |
| **STEP / IGES / DXF / STL Coverage** | STEP AP214/AP242 (assemblies + PMI + GVP), DXF R12/2000+ read/write, STL read/write, IGES 126/128 (general trimmed IGES tracked in [#3220](https://github.com/barocss/cad/issues/3220)) | Full STEP AP203/214/242, IGES trimmed solids, BREP |
| **General Freeform Booleans & Fillets** | Analytic + NURBS Booleans with explicit typed refusals on coplanar/tangent/branching edge cases (tracked in [#3225](https://github.com/barocss/cad/issues/3225), [#3227](https://github.com/barocss/cad/issues/3227)) | Broadest general NURBS/freeform coverage from 30+ years of C++ kernel history |

---

## 7. `v0.5.8` Interactive Baseline, Closed-Form Oracle, Inverse Validity & Shadow Certification

Fresh uncached measurements captured on **`v0.5.8` (`121e26945`)** on Apple M3 Max (Node.js v22.19.0, 5–7 uncached runs, perturbed inputs for 100% cache-miss B-Rep rebuilds):

### 7.1 Uncached Interactive Kernel & Parametric Engine Timings (`v0.5.8`)

| Workload | Scope / Geometry | Median (ms) | Min (ms) | Strict Valid |
| --- | --- | ---: | ---: | :---: |
| **Box Extrude** | `60×40×12 mm` prismatic solid (`brepFromPrismatic`) | **0.62** | 0.40 | PASS |
| **Bracket-01 (Full Parametric)** | Uncached `starterDoc()` full B-Rep + mesh `evaluateDoc` (`q=1`) | **6.33** | 5.94 | PASS |
| **Single Edge Fillet** | `60×40×12 mm` box, 1 edge `R=2.0 mm` (`finishBrepEdges`) | **4.72** | 4.46 | PASS |
| **12-Edge Body Fillet** | `60×40×12 mm` box, all 12 edges `R=1.5 mm` (`finishBrepEdges`) | **96.92** | 93.44 | PASS |
| **Carve 3-View + Soft-Fillet `R1.5`** | 3 orthogonal views + resilient soft-fillet `R=1.5 mm` (8 edges, 14 faces) | **66.87** | 62.58 | PASS |
| **TopoKey v2 Semantic TNP Heal** | 2-hole plate face signature capture + semantic heal (`confidence = 0.960`) | **0.18** | 0.16 | PASS |
| **InverseEditResolver (Class 1 `+0`)** | Single direct-edit face drag solved to upstream sketch/extrude (`+0` nodes) | **0.04** | 0.02 | PASS |

### 7.2 Accuracy, Parametric Validity & Shadow Promotion Gates (`v0.5.8`)

| Verification Gate | Command / Source | Measured Result (`v0.5.8`) | Status |
| --- | --- | --- | :---: |
| **Closed-Form Analytic Oracle Suite (#3602)** | `pnpm check:oracle` ([`docs/oracle.md`](../../docs/oracle.md)) | **48/48 (100.0%)** across 13 categories (`1,099 ms`); worst `volRel = 3.26e-11`, `areaRel = 8.25e-9`, `COM = 8.74e-10 mm`, `bbox = 7.11e-15 mm`, `0` discrepancies | PASS |
| **Inverse Class 1 (`+0`) Coverage Corpus (#3595, #3622)** | `inverse-edit-coverage-3595.test.ts` (15 models, 338 probes, `608.3 ms`) | Class 1 (`+0`) = **257/338 (76.0%)**, Zero-Bloat (`+0`) = **265/338 (78.4%)**, **Post-Edit Evaluation Validity = 281/281 (100.0%)** (`minPostEditValidRate = 1.0`) | PASS |
| **`TopoKey v2` Face & Edge TNP Survival (#3576, #3588, #3600, #3621)** | `topokey-v2-*.test.{mjs,ts}` & `p0-rematch-3hole-and-inverse-nan-3621.test.ts` | **10/10 (100%)** Face + **10/10 (100%)** Edge survival; 0% silent misbinding on 2/3-hole sibling deletions | PASS |
| **`KernelOpShadowHarness` Promotion Thresholds (#3596)** | `packages/barocss-cad/src/plugin/shadow-harness.ts` (`DEFAULT_*`) | **`maxVolumeDriftRatio = 1e-4`** (`0.01%`), **`maxHausdorffMm = 0.05 mm`**, mandatory corpus certification + zero null/non-manifold B-Rep regressions before `override` | ENFORCED |
| **Layer 0 Micro-Kernel Boundary (#3599)** | `pnpm check:microkernel` & `pnpm check:deps` | **HARD ZERO (`0`)** Layer 0 → `features/` edges (`legacyFeatureEdges = []`, `@barocss/cad` `runtime-sccs = 0`, `upward-layer = 33`) | PASS |

### Reproducing Locally
```bash
pnpm --filter @barocss/cad build:library
node packages/barocss-cad/scripts/benchmark-report.mjs
pnpm check:oracle
RUNS=3 node packages/barocss-cad/scripts/perf-bench.mjs run boolean-100face-pair,patterned-plate-holes-2000,box-fillet-12-edges
```
