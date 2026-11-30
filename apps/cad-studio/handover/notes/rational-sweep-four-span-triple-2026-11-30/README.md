# D2383 — Sweep across a triple knot on a four-span rational rail

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `82735ad14f20273e8af8cd7ff9c55c1a7bb12f72`.

The base rejects the R1 D-section on each four-span rational rail with a triple knot at 4, 8 or 12 and simple knots at the two other values. Headed Studio disables Apply and Cancel preserves each source document.

## Decision

Allow up to five sorted interior entries across two or three source knots, with at most three entries per knot. Apply the existing exact velocity and clearance proofs to the original coefficients and knots. At the triple knot, compare the two velocities in the authored parameter units. Split the fitted wall there. Keep the other two knots inside their charts and retain the established fit, clearance and coefficient limits.

A parallel velocity with a different speed still refuses. A turn-back rail still fails clearance. Four-span layouts with six interior entries remain outside this admission. The polynomial fallback and the existing three-span scopes pass their prior checks.

## Evidence

- Each accepted result is a strict-valid closed solid with eight faces, 15 edges, nine vertices, 30 coedges and genus zero. The triple knot shares one exact three-edge section with oppositely oriented twins and parameter curves. The two simple knots stay inside degree-five charts with multiplicity four. Samples approaching the simple knots agree within the native derivative check tolerance.
- Independent transported D-section evaluation gives maximum sampled deviations of 0.000638924, 0.000706016 and 0.000394349 mm against 0.005 mm. Each native solid has a volume within 0.005 mm³ of the independent section-area and rail-length result. Native serialization preserves the original path, B-rep and fit report.
- Headed Studio applies all three placements and preserves them through Undo and Redo. The triple-middle case also passes Preview and Cancel, native-joint inspection, the copied path check in History, native Save and fresh Open. Explicit desktop approval of a local Agent proposal gives the same native shape and fit report. The two defined refusal controls preserve the document.

## Validation

- PASS — CAD build, native oracle, focused kernel, Model and Studio tests, scoped ESLint, Model types and Studio production build. 106 kernel, 16 Model and 13 Studio tests pass. The selected desktop edge has a maximum measured normal angle of 0.000253°.
- PASS — Node 22.19.0 runs 3,501 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,499 pass, zero fail and two existing tests are skipped.
- FAIL — The inherited Model robot-collision discrepancy and 21 code-shape findings reproduce. No new code-shape findings.
- NOT_RUN — Mobile, external readers, hosted inference and more densely repeated-knot layouts.

Evidence stays outside Git. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
