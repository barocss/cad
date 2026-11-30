# D2381 — Sweep across an adjacent double and triple knot

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `f6fcd0632fa352ebf57a02ce9ffcc8c853fb56b8`.

On the base, the R1 D-section cannot preview on two three-span rational cubics with a double and a triple interior knot. The kernel rejects the five authored entries before it evaluates clearance. Headed Studio disables Apply and preserves the source on Cancel.

## Decision

Admit the two interior orders on a three-span clamped rational cubic. Keep the four-entry limit for the other supported multi-span layouts. Pass the original coefficients and knots to the exact homogeneous extraction and clearance checks. Require equal one-sided velocities at the triple knot. Reuse the two-section sewing path at both authored knots, where wall derivatives can differ.

The clearance control still refuses. The original triple-last fixture used for baseline reproduction fails the existing clearance proof after admission. A separately authored triple-last rail verifies the accepted geometry. An unequal-speed triple knot and a rational rail with two triple knots still refuse.

## Evidence

- The accepted rails each have three native wall charts on the original parameter domains [2, 5], [5, 9] and [9, 14]. At each join the section has three shared edges, six oppositely oriented coedges with pcurves, and no internal cap. Strict validation reports 11 faces, 21 edges, 12 vertices and genus zero.
- An independent curve evaluator and transported D-section oracle measure maximum sampled deviations of 0.001388025 mm and 0.001611505 mm against 0.005 mm. One-sided derivatives differ at both joins, with maximum sampled derivative errors of 0.015146 and 0.022274 mm per parameter unit. Native volumes are 132.831327732 and 133.018291502 mm³. Both source paths, shapes and fit reports survive native serialization.
- Desktop Studio verifies Preview, Cancel, Apply, Undo and Redo. It measures both joins and shows the copied rail in the History inspector. Native Save and fresh Open preserve the complete document and native result. A local Agent dry run preserves the source and an explicit desktop approval produces the same native result. The other knot order also applies in Studio.

## Validation

- PASS — CAD build, focused kernel and Model checks, scoped Studio checks, Model types, Studio production build and affected ESLint. 98 kernel, 16 Model and 13 Studio tests pass. The two selected desktop edge angle maxima are 0.107583° and 0.003284°.
- PASS — Node 22.19.0 runs 3,493 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,491 pass, zero fail and two existing tests are skipped.
- FAIL — The retained first alternate fixture still refuses on clearance. The inherited Model robot-collision discrepancy and 21 code-shape findings remain.
- NOT_RUN — Mobile, external CAD readers, hosted inference and other additional repeated-knot layouts.

Evidence stays outside Git. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
