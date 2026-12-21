---
name: antt-brep-verification
description: Formal AnTT specification and continuous differential conformance workflow for @barocss/cad B-Rep topology (BrepEditor Euler operators), NURBS/Bernstein subdivision bounds, analytic boolean cavity XOR parity, and Z-buffer rasterization. Use whenever adding or modifying Euler operators, B-Rep manifold invariants, Bernstein/BVH culling, shell parity, or depth rasterization in barocss/cad.
---

# `AnTT` B-Rep Formal Specification & Continuous Conformance Skill

Whenever you modify topological, subdivision, boolean-parity, or depth-rasterization invariants in `@barocss/cad` or `@barocss/cad-projection`, keep the formal **`AnTT`** specifications and differential conformance gate in lockstep.

## 1. Where the Formal Specs Live

- `packages/barocss-cad/specs/antt/antt-project.json` — project manifest (`root: "Lib"`, `src: "src"`).
- `packages/barocss-cad/specs/antt/src/Lib.antt` — root module exporting all verified submodules.
- `packages/barocss-cad/specs/antt/src/BrepEuler.antt` — natural-number ($\mathbb{N}$, underflow-free) formalization and inductive proofs of `BrepEditor` (`mvfs`, `mev`, `mef`, `kemr`, `kfmrh`):
  - `trace_euler_poincare`: $V + 2F + 2G \equiv E + L + 2S$
  - `trace_twin_coedges`: $C \equiv 2E$
  - `trace_loops_ge_faces`: $F \le L$
- `packages/barocss-cad/specs/antt/src/BernsteinBounds.antt` — De Casteljau convex-hull subdivision enclosure (`cubic_left_subdivision_enclosed`, `cubic_right_subdivision_enclosed`), disjoint interval culling soundness (`disjoint_spans_sound`), and projected Bernstein lower-bound positivity (`projected_lower_bound_positive`).
- `packages/barocss-cad/specs/antt/src/BooleanAndDepth.antt` — nested cavity shell XOR parity (`shell_crossing_involutive`) and screen-space barycentric / Z-buffer monotonicity & idempotence (`bary_unnormalized_sum`, `zbuf_monotone`, `zbuf_idempotent`).

## 2. Mandatory Zero-Hole & Co-Evolution Rules

1. **Zero Proof Escapes**: Never commit `?`, `{! ... !}`, `axiom`, `postulate`, `sorry`, `admit`, `unproved`, or `proved = False` in any `.antt` file. `pnpm check:antt-invariants` automatically fails the build if any escape token appears.
2. **Co-Evolve Spec + Differential Harness**:
   - When adding a new Euler operator or topological transition in `packages/barocss-cad/src/brep/brep-euler.ts`, add its `step_<op>` transition and preservation lemma to `BrepEuler.antt`, extend `EulerTrace`, and exercise the new operator in `scripts/check-antt-invariants.mjs`.
   - When adding a new Bernstein / NURBS culling rule or raster depth update rule, add the soundness theorem to `BernsteinBounds.antt` or `BooleanAndDepth.antt` and add a differential runtime check in `scripts/check-antt-invariants.mjs`.
3. **Run Verification Before Opening or Updating Any PR**:
   ```bash
   pnpm --filter @barocss/cad build:library
   pnpm --filter @barocss/cad-projection build:library
   pnpm check:antt-invariants
   node --test scripts/check-antt-invariants.test.mjs
   ```
   If you have the native `antt` proof checker binary installed (`anthropics/rattle`, Apache-2.0), pass `ANTT_BIN=/path/to/antt pnpm check:antt-invariants` to run machine-checked dependent-type verification alongside the 47,000+ mutation differential fuzzer.
