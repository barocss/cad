# PR Gate Checklist

A passing build or type-check alone is **never** sufficient to mark a change done. Run and record the executed checks matching the areas you touched.

## Global Baseline (Always)

- [ ] `scripts/type-check.mjs` passed for affected packages.
- [ ] `scripts/run-changed-tests.mjs` passed (plus new regression test for bug fixes).
- [ ] No `--skip-clearance` flag used in any verification run.
- [ ] Zero silent workarounds, swallowed diagnostics, or unverified claims.

## By Changed Area

### DSL / Compiler / Decompiler (`packages/barocss-barocad`)
- [ ] Forward `COMPILE` passes (`manifoldOk: true`, expected body count, `doc.bodies` metadata intact).
- [ ] `RT` passes (`compile -> decompile -> recompile` preserves body count, appearance count, BBox, volume, and symbolic `check` expressions).
- [ ] Error diagnostics preserve original root-cause codes (no bounding-box masking).

### B-Rep Kernel / Sheet / Frames / Parts (`packages/barocss-cad`, `barocss-cad-sheet`, `barocss-cad-frames`, `barocss-cad-parts`)
- [ ] `scripts/check-kernel-invariants.mjs` passed.
- [ ] `scripts/check-oracle.mjs` passed for affected oracles (`CROSS_ORACLE`).
- [ ] `GROUND_BBOX` verified (`min_z`, `flush`/`contact` seating, exploded/cutaway bounds).

### Model / Assemblies / Clearance (`packages/barocss-cad-model`)
- [ ] `DisplayFace` / persistent face attribution (e.g., `originFeatureId`) intact after booleans, mirrors, and shells.
- [ ] Full `clearance` executed without `--skip-clearance`; `CROSS_ORACLE` matches between `check` queries and clearance analyzer.
- [ ] For 160+ body fixtures, modes executed in separate Node processes.

### GPU / Viewer / Decals (`packages/barocss-gpu`, `packages/barocss-viewer`)
- [ ] `scripts/barocad-gpu-verify.mjs` executed and visual output inspected.
- [ ] Material appearances and decal color/placement remain consistent across `BASE`, `CUT`, and `EXP` modes.

### Performance Changes
- [ ] Before/after `node --cpu-prof` table recorded with `Self %` and `Total %` (see [perf-trace.md](perf-trace.md)).
