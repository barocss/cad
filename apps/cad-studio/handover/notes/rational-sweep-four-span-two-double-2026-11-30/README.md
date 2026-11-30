# D2382 — Sweep across two double knots on a four-span rational rail

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `f7d281decc897bca42b07934181cfbdc7dc2aa6f`.

The base rejects an R1 D-section on each of the three four-span rational rails. They place one simple and two double interior knots at 5, 8.5 and 12 on [2, 16]. Headed Studio refuses Preview and Cancel preserves the source.

## Decision

Admit four-span clamped rational cubics with five authored interior entries arranged as two double knots and one simple knot. Exact extraction and whole-rail clearance use the original coefficients and knots. The two double knots split the fitted wall into three charts. The simple knot stays inside its chart with continuous first derivatives. Use the existing fit stations, error target and coefficient budget. The admitted fit can have up to 11 control points across the longitudinal direction of one wall chart. The tolerance refusal reports that limit.

Keep the refusal for a rail that turns back, for a four-span rational rail with one triple and two simple knots, and for one with three double knots. Previous three-span repeated-knot and four-span single-double inputs pass their original tests.

## Evidence

- The three cases produce strict-valid closed solids with 11 faces, 21 edges, 12 vertices, 42 coedges and genus zero. Each double knot shares the exact three-edge section between its walls. The paired coedges have opposite orientation and parameter curves. Two caps remain at the outer ends.
- Source position and velocity agree at each join. The two double knots have distinct one-sided wall derivatives. The simple knot is internal to one degree-five wall chart with multiplicity four. Samples approaching it from both sides agree within the derivative check tolerance. The independent transported D-section evaluator measures maximum sampled deviations of 0.001389751, 0.002362342 and 0.002362374 mm against the 0.005 mm target.
- All three cases pass Preview, Apply and Undo/Redo in desktop Studio. The simple-middle case also passes Cancel, the two selected native-joint measurements, the copied path check in History, native Save and fresh Open. Explicit approval of a local Agent proposal yields the same native shape and fit report as manual Apply. The turning case disables Apply.

## Validation

- PASS — CAD build, final native oracle, focused kernel, Model and Studio tests, scoped ESLint, Model types and Studio production build. 102 kernel, 16 Model and 13 Studio tests pass. The selected desktop edge angle maxima are 0.065600° and 0.006807°. The focused run started before the final simple-knot derivative probe was added. The four final native checks and full kernel run include that probe.
- PASS — Node 22.19.0 runs 3,497 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,495 pass, zero fail and two existing tests are skipped.
- FAIL — The inherited Model robot-collision discrepancy and 21 code-shape findings reproduce. No new code-shape findings.
- NOT_RUN — Mobile, external readers, hosted inference and longer or unsupported repeated-knot patterns.

Evidence stays outside Git. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
