# D2370 — Desktop performance baseline for 120 placed brackets

P4 [row 23](../../roadmap-rows/23.md) · [#853](https://github.com/barocss/cad/issues/853) · Product base `1b8efced8724e7ab2742bd84c846b4fb0200c2d2`.

## Fixed scene

The existing browser benchmark's fixture has 120 placements of one holed 30 × 12 × 6 mm bracket, part `bracket` revision `A`. The fixture helper produces the same 60,138 input bytes as the previous benchmark. Its SHA-256 is `b9eda0b08ef52f26f6519d5590b1a218d20a86cb6b47c06ef4e058648dfc3186`. All five native saves have 162,065 bytes and SHA-256 `325f2a3d5cd2ef0ce78830420c7c7272d90d00ebf2721c1530ed625d6998658c`.

Node v22.19.0, headed Chrome 158.0.8127.89, Apple M3 Max (Mac15,11), 36 GiB RAM, Darwin 24.6.0. WebGPU, 1440 × 1000 CSS pixels at DPR 1, default shaded display. One Chrome process group, five serial trials, and a new context before each original Open and each saved-file fresh Open. One-minute load average was 7.44 at start and 7.72 at finish. Every orbit starts with the same fitted ISO orthographic camera. Pick and placement use the fitted Top view.

## Desktop timing

Elapsed wall time includes Playwright input and the stated readiness checks. Open ends at the open document, 120 displayed instance bounds, fresh model and two animation frames. Save includes copying and verifying the emitted file. Pick ends at the selected outliner row and two frames. Preview is a four-step 6 mm X drag with the pointer held, the drag active and a WebGPU frame submitted. Apply ends at the accepted placement and two frames. The open rows measure the named browser-context and file states after Studio is ready.

| Operation | Median (ms) | Range (ms), five trials |
| --- | ---: | ---: |
| Open original in a fresh context | 360.2 | 336.7–381.1 |
| Reopen saved file in the same context | 298.6 | 281.5–323.9 |
| Reopen saved file in a fresh context | 344.6 | 338.4–361.1 |
| Project Save | 147.9 | 101.6–505.5 |
| Pick occurrence i60 | 61.8 | 61.5–62.6 |
| X drag to rendered preview | 119.8 | 112.2–124.8 |
| Release to committed placement | 116.5 | 115.7–154.8 |

Right-button orbit uses 60 pointer positions per trial with a 16 ms requested pause. All five trials submit 60 distinct WebGPU animation frames. Across 295 within-trial intervals, p50 is 16.7 ms and p95 is 33.3 ms. Per-trial p95 is 33.2–33.9 ms. These intervals measure frame submissions. The 60 idle hover positions cause 1, 1, 1, 1, 1 submitted frames across the individual trials, so a hover cadence is unavailable.

The median of the five sampled Chrome RSS peaks is 1370.8 MiB (range 1228.6–1439.5 MiB). Sum the resident set of the process IDs Chrome reports, at a requested 250 ms interval. There were 157 successful polls, with 28–37 per trial. Shared pages can appear in more than one process. RSS is a process-group estimate.

## Verification

- **PASS — native shape and display.** Strict native checking, bounds `[0,0,0]..[30,12,6]`, and analytic volume `2160 − 48π` mm³ agree for the source and reopened bracket. The native digest is `3719ca58b63554e1d31d7c78d1d3bee9c26290784ed19a85a8d2d17836aac075`. All 120 displayed boxes agree with the translated native bounds. Assembly bounds are `[0,0,0]..[430,212,6]`.
- **PASS — input and persistence.** The real canvas click selects `i60`. The held gizmo shows the new position while the accepted project retains the old placement. Release moves only `i60` from X200 to X206. Undo restores the source. Project Save and fresh Open retain the exact placements, bracket digest, bounds and renderer pick. All 1,352 frozen entries match through cleanup, with zero page or console errors. Five test files came from local native Save.
- **PASS — benchmark source.** Node syntax checks, scoped lint with inherited warnings in the former runner, and the byte-for-byte fixture comparison pass. An earlier run used left-drag and entered selection mode. The camera assertion caught it. The final run uses the documented right-button orbit. A second trial passed before removal of an unused helper flagged by lint.
- **NOT_RUN — follow-up.** A second revision comparison, LOD/adaptive-mode comparison, hover frame cadence, native throughput, full kernel suite, mobile and release.

## Repeat the baseline

Run from the repository root on Node 22.19.0. Set `PW_DIR` and `CHROME` to the existing local Playwright and Chrome. Set `OUT` to a fresh evidence directory outside the repository. Use the established heavy-run gate and freeze the worktree while Studio runs.

```sh
"$CAD_BENCH_GATE" acquire heavy 480 D2370-placed-brackets
trap '"$CAD_BENCH_GATE" release' EXIT
ASSEMBLY_BENCH_FROZEN=1 node apps/cad-studio/test/bench-assembly-baseline-browser.mjs "$OUT"
```

Use the median and range for the five operation trials. For orbit, pool successive frame differences within each trial and use the nearest-rank 95th percentile. For memory, take each trial's largest sampled RSS, then the median and range. The driver writes the original measurements outside Git.
