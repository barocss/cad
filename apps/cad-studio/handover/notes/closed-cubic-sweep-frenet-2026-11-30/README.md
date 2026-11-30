# D2378 — Add a Frenet frame to fitted closed cubic Sweep

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#786](https://github.com/barocss/cad/issues/786) · Base `563184367c53474232ea9a88367f239bb255824a`.

## Decision

Frenet aligns section X with the principal normal and section Y with the binormal. Admit the frame when the Bernstein hull of velocity crossed with acceleration has a positive bound on each extracted Bézier span, with bounded subdivision and a floating-point guard. That test includes points between fit stations. The reported curvature lower bound applies to the extracted cubic coefficients. Keep the existing rail clearance, fitted injectivity and strict B-rep checks.

Reuse the shared section position at each cubic join. Fit each carrier with its own one-sided Frenet derivative. A C2 rail has a continuous Frenet frame. A jump in torsion across the join can produce a genuine wall crease. The seam measurements reflect that crease. Frenet needs no rotation correction at closure.

Studio exposes Automatic and Frenet for a fitted closed cubic rail. On a saved automatic or Frenet Sweep, History edits the frame without changing its original rail or chart intervals. Local Agent edits use `sweepFrame` and the current part revision. Frenet is exclusive with a section guide. Existing saved commands retain their default behavior.

## Evidence

- Kernel fixtures cover the original nonplanar 4-span cubic and its planar projection. Compare the principal normal in each span and the two one-sided native derivatives against independent calculations at every original knot. The planar specimen has a smooth seam. The nonplanar specimen retains its genuine direction jump in the wall tangents. Both produce one strict-valid closed shell and reopen with the same native coefficients.
- Reject an interior curvature zero away from the sampled stations. In desktop Studio the 8-span planar inflection specimen previews with the automatic frame, then refuses Frenet with Apply disabled and the document preserved.
- Desktop Studio selects Frenet, edits an automatic Sweep in History, measures the four retained seam edges, and preserves the changed native result after Undo, Redo, Save and fresh Open. The reported curvature lower bound is 0.0005771154 per mm. The four maximum sampled seam angles are 0.273072, 0.274731, 0.273072, 0.250393 degrees. The comparison uses the maximum of the displayed range. The first local browser harness attempt read its minimum and was corrected; product geometry was unchanged.
- Local MCP refuses a stale revision. A fresh dry run leaves the file unchanged. After explicit approval in Studio, the Agent candidate matches the native History result. A separate native control combines Frenet with 30° midpoint twist, 1.3 midpoint scale and a rotated square opening. Strict validation gives one body and two shells with 128 faces and 256 edges.

## Validation

- PASS — CAD build, 76 focused kernel tests, 9 focused Studio tests, affected ESLint, Model types and Studio production build. The Model Sweep selection passes 42 cases.
- PASS — Node 22.19.0 runs 3,486 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,484 pass, zero fail and two existing tests are skipped.
- FAIL — The inherited Model robot-collision time discrepancy reproduces. Code-shape reports the existing 21 entries with zero additions.
- NOT_RUN — Mobile, external readers, hosted inference, the fixed and binormal frames, and general curvature certification for authored noncubic curves.

Evidence stays outside Git. Issue #786 links the desktop scenes. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
