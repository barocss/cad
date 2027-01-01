---
name: verify-barocad
description: Verifies BaroCAD DSL, kernel, decompiler round-trip, clearance, and GPU render changes with minimal reproductions, 4 invariants, and measured evidence. Use when debugging, profiling, or gating PRs in barocss/cad.
---

# verify-barocad

Verification contract for `barocss/cad` inspired by `pstack`: reproduce minimally, prove root cause at `file:line`, enforce invariants without silent workarounds, and gate completion on executed evidence.

## Repository Map (Verified Paths)

| Layer | Path | Role |
| :--- | :--- | :--- |
| DSL / Compiler / Decompiler | `packages/barocss-barocad` | Parsing, compilation, round-trip decompile, `check` / clearance queries |
| Core B-Rep Kernel | `packages/barocss-cad` | Exact topology, booleans, fillets, shells, SSI, mass properties |
| Parametric Document Model | `packages/barocss-cad-model` | History graph, `DisplayFace`, mates, contact solver, assemblies |
| Domain Modules | `packages/barocss-cad-sheet`, `packages/barocss-cad-frames`, `packages/barocss-cad-parts`, `packages/barocss-cad-solver`, `packages/barocss-cad-drawing` | Sheet metal, frames/weldments, standard parts, GCS solver, 2D drawing |
| Renderer / Viewer | `packages/barocss-gpu`, `packages/barocss-viewer` | WebGPU PBR, decal rendering, silhouettes, camera views |
| CLI | `packages/barocss-cad-cli` | Command-line entrypoint for BaroCAD workflows |
| End-to-End Verify | `scripts/barocad-gpu-verify.mjs` | Compile + round-trip + clearance + GPU/render verification |
| Supporting Scripts | `scripts/barocad-cpu-render.mjs`, `scripts/check-kernel-invariants.mjs`, `scripts/check-oracle.mjs`, `scripts/bench-kernel.mjs`, `scripts/type-check.mjs`, `scripts/run-changed-tests.mjs` | CPU render fallback, invariant/oracle checks, benchmarks, type/test gates |

## 4 Core Invariants

1. **`COMPILE`**: Clean forward compile with `manifoldOk: true`, expected body count, valid `doc.bodies` metadata, and zero silent drops.
2. **`RT` (Round-Trip)**: `compile -> decompile -> recompile` preserves body count, appearance count, symbolic `check` expressions, BBox, and volume within tolerance.
3. **`CROSS_ORACLE`**: Independent oracles agree (for example, `check floating_parts` vs `analyzeBarocadAssemblyClearance.floatingCount`, symbolic checks vs numeric checks).
4. **`GROUND_BBOX`**: Grounded parts and exploded/cutaway assemblies respect expected `min_z`, contact/flush seating, and BBox bounds.

## Non-Negotiable Rules

- **No Silent Workaround**: Do not mask failures by relaxing tolerances, swallowing diagnostics, dropping metadata, or skipping checks.
- **Never pass `--skip-clearance`**: Clearance verification is part of the `CROSS_ORACLE` / `COMPILE` gate. If clearance is slow, profile and fix the bottleneck instead of bypassing it.
- **Minimal Repro First**: Reduce failing `.barocad` fixtures to **5–25 lines** isolating the exact feature combination before editing code.
- **Process Isolation at 160+ Bodies**: For assemblies with **160+ bodies**, run each mode (`BASE`, `CUT`, `EXP`, `VAR`) in a **separate Node process** so GC/memory pressure, module caches, and CPU profiles do not contaminate across modes.

## Playbooks

- [Bug Fix Playbook](references/bug-fix.md) — minimal repro → `file:line` root cause → minimal fix → `scripts/barocad-gpu-verify.mjs` evidence.
- [Performance Trace Playbook](references/perf-trace.md) — `node --cpu-prof` baseline vs after `Self %` / `Total %` comparison (no guessing).
- [PR Gate Checklist](references/pr-gate.md) — executed verification checklist by changed area (`DisplayFace`, `RT`, `clearance`, invariants).
