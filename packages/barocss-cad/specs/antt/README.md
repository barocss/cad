# `@barocss/cad` Formal `AnTT` Specifications & Continuous Differential Conformance

Machine-checkable dependent-type specifications written in **`AnTT`** (syntax compatible with [`anthropics/rattle`](https://github.com/anthropics/rattle), Apache-2.0) paired with a fast, zero-dependency differential conformance gate (`pnpm check:antt-invariants`) that runs on every Pull Request in `.github/workflows/cad-ci.yml`.

## Specification-to-Kernel Mapping

| `AnTT` Module | Formal Theorems | Verified TypeScript Implementation |
| --- | --- | --- |
| `src/BrepEuler.antt` | `trace_euler_poincare` ($V + 2F + 2G \equiv E + L + 2S$), `trace_twin_coedges` ($C \equiv 2E$), `trace_loops_ge_faces` ($F \le L$) | `packages/barocss-cad/src/brep/brep-euler.ts` (`BrepEditor`: `mvfs`, `mev`, `mef`, `kemr`, `kfmrh`) |
| `src/BernsteinBounds.antt` | `disjoint_spans_sound`, `midpoint_in_span`, `cubic_left_subdivision_enclosed`, `cubic_right_subdivision_enclosed`, `projected_lower_bound_positive` | `packages/barocss-cad/src/brep/bernstein-vector-bound.ts` (`bernsteinVectorLowerBound`), `brep-bounds.ts` |
| `src/BooleanAndDepth.antt` | `shell_crossing_involutive`, `zero_crossing_identity`, `bary_unnormalized_sum`, `zbuf_monotone`, `zbuf_idempotent` | `packages/barocss-cad/src/features/analytic-boolean.ts` (`#3347`), `packages/barocss-cad-projection/src/raster.ts` (`rasterDepthTriangle`), `studio-preview.ts` (`ArenaStudioRenderer`) |

## Continuous Verification (`pnpm check:antt-invariants`)

Every CI run executes two complementary verification layers in `< 120 ms`:

1. **Static `.antt` Spec Audit (+ Native `antt check` when installed)**:
   - Verifies `antt-project.json`, root `Lib.antt` module graph completeness, and required `pub` theorem signatures.
   - Rejects any incomplete proof hole (`?`, `{! ... !}`), unverified escape (`axiom`, `postulate`, `sorry`, `admit`), or disabled proof flag (`proved = False`, `unproved`).
   - Automatically invokes `<ANTT_BIN> check --no-cache src` whenever `ANTT_BIN` is set or `antt` is present on `PATH`.
2. **Differential Kernel Conformance Fuzzing**:
   - Executes `1,000` seeded multi-shell (`S = 1..3`), inner-ring (`kemr`), and through-hole (`kfmrh`, genus $G \le 7$) B-Rep construction traces (`47,000+` step-by-step operator mutations) against the built `BrepEditor`, checking all three `BrepEuler.antt` theorems after every mutation.
   - Verifies `2,000` seeded 3D cubic Bézier curves against `bernsteinVectorLowerBound` and De Casteljau convex-hull subdivision theorems.
   - Verifies nested 3-shell analytic boolean XOR parity (`booleanAnalytic`) and `200`-triangle Z-buffer monotonicity & idempotence (`rasterDepthTriangle`).
