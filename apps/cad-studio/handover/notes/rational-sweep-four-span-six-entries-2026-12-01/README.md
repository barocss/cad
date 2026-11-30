# D2384 — Sweep four-span rational rails with six interior entries

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Studio and kernel verification base `e9a05b4f6ae211db9a9e6b8f20c512ee5ce41ea5`. Push base `ee739d662c67b6c7c0b1c097ba713d7af103f2c5`.

The original base `41eb4614bc534db068626277a81f25e2e03585d4` rejects all seven layouts before fitting. Headed Studio reproduces the refusal on one rail with a triple and a double knot and one rail with three double knots. Both preserve the source on Cancel.

## Decision

Admit six interior entries across three knots on a four-span rational cubic. The six orders of a triple, a double and a simple knot share two sections and keep the simple knot inside its chart. Three double knots share three sections. Preserve the five-entry limit on three-span rails, the multiplicity-three bound at each knot, the exact source velocity comparison and the clearance proofs.

For four fitted wall charts, try 21, 25 or 29 longitudinal control points before splitting. The three joins share one longitudinal pole index each. This gives six, seven or eight longitudinal control points per chart. The fit with two shared sections keeps its existing budget. Continue to refuse an unequal velocity at a triple knot and a rail that turns back. Inputs with seven or more interior entries remain outside the admitted four-span scope.

## Evidence

The original implementation passes 3,507 kernel tests before the incoming Projection integration. The seven-case Studio run and the relevant checks repeat on the integration base. The workspace links used the local copies of the packages and pinned compiler after the offline store reported a missing tarball. The last incoming commit changes the optional 2D fill accuracy and its tests. The validated Sweep, Model and kernel sources are byte-identical at the push base. The affected fill tests, Model types and Studio production build run on that base.

- Independent transported D-section checks give a maximum sampled deviation of 0.000694375 mm across the seven rails against the 0.005 mm target. Mass checks agree with independently integrated centerline length times section area within 0.005 mm³.
- The mixed layouts each have 11 faces, 21 edges, 12 vertices and 42 coedges. The three-double layout has 14 faces, 27 edges, 15 vertices and 54 coedges. Each joined section has three exact edges with opposite coedge orientations and parameter curves. In the three-double layout, the third set belongs to charts three and four. Two end caps remain and the genus is zero. Native serialization preserves the source, B-rep and fit report on all seven rails.
- One headed Studio run applies all seven cases and checks Undo and Redo. On one case from each family it also checks Cancel, the native joint inspector, the copied path in History, native Save, fresh Open and explicit local Agent approval. Manual Apply, fresh Open and the Agent approval produce the same native digest for each verified family. The speed and clearance refusals preserve both input documents.

## Validation

- PASS — CAD build, eight independent-oracle kernel tests, focused CAD, Model and Studio tests, scoped ESLint, Model types and Studio production build. On the original base, 114 kernel tests pass. On the integration base, the eight native oracles, 16 focused Model tests and 13 Studio tests pass. The selected desktop edge normal-angle maxima are 0.031428° and 0.003091° for the mixed rail and 0.030161°, 0.017319° and 0.034177° for the three-double rail.
- PASS — Node 22.19.0 runs 3,607 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,605 pass, zero fail and two existing tests are skipped.
- FAIL — The inherited Model robot-collision discrepancy and 18 code-shape findings reproduce. No new code-shape findings.
- NOT_RUN — Mobile, external readers, hosted inference and four-span layouts with more than six interior entries.

Evidence stays outside Git. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
