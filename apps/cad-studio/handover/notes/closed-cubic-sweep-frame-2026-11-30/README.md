# D2374 — Correct the frame of a closed cubic Sweep

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#786](https://github.com/barocss/cad/issues/786) · Base `aded1aaafca6452cc4073a3dac3acd51f8a038f3`.

## Decision

Carry a single square without holes along a common-weight cubic with matching endpoints and matching velocity and acceleration at each join. Use the existing rotation-minimizing transport. Measure the difference between the initial frame and the frame after one turn. Apply the opposing rotation in proportion to accumulated rail length. The four fitted tracks fix the shared corner positions and first derivatives. Stitch the original cross sections into one ring with reciprocal trim references.

Keep the authored knots, control points and profile recipe. Check curvature and section separation on both cyclic ranges of the source rail. Check separation or fixed-axis Jacobian bounds on the fitted volume before native construction. Retain the existing open and analytic path behavior. Report the native fit and closure correction through the same Studio and local Agent inputs.

## Evidence

- **Base refusal.** Actual Studio admits the Direct authored curve and refuses the valid closed cubic as an open rail. The square and both curves stay in the document.
- **Independent native reference.** Four C2 cubic spans, 13 integer control points, unit weights. The independently integrated original rail is 571.0629078891 mm long and has -0.098570290307 rad of transport roll. The first authored knot occurs at 28.9624% of the rail length and 25% of its parameter interval. The three original knot sections agree with length-based correction. Exact source hull checks separate 464 nonlocal pairs, and certify the remaining 32 adjacent or seam pairs and 32 same-subspan cases for a radius-2 mm envelope. The lower curvature radius bound is 19.67495 mm.
- **Fitted native result.** The 2 mm square builds one valid genus-one shell with 32 faces, 64 edges and 32 vertices. Edge/surface gap is 0 mm and maximum parameter-curve gap is 5.945e-14 mm. All four closure edges measure 0° in Studio. The sampled fit is 0.008765 mm against 0.01 mm over 257 stations. A separate RK4 calculation checks 32,768 corners at 8,192 stations. Its maximum observed error is 0.008853 mm. The source rail's C2 condition and the fitted walls' C1 seam are different checks.
- **Studio.** An unchanged endpoint with a mismatched final tangent refuses Apply. The original rail previews and applies. History changes the square from 2 mm to 2.5 mm. The copied rail is unchanged. Undo, Redo, Save and fresh Open retain the accepted geometry, fit and closure. Original volume is 2283.91346 mm³ and edited volume is 3569.11268 mm³.
- **Local Agent.** Discover the supported closed profile and rail. Bind the dry run to the current document and Direct curve revisions. Preview the unapplied proposal and explicitly approve it in Studio. The approved native digest equals manual Apply. Open the saved document in the local MCP reader and verify the returned fit and closure.

## Validation

- PASS — CAD package build, changed-file lint, 68 focused kernel tests, 9 focused Studio tests, Model types and 42 Model Sweep checks, Studio production build.
- PASS — Node 22.19.0 runs 3,478 kernel tests in 460.2 s. 3,476 pass, zero fail and two existing tests are skipped.
- FAIL — Model Sweep selection includes one inherited robot collision time regression. The base and candidate both produce 0.03902333010941327 against 0.0390231616736922 in the same test. The new native and Studio Sweep checks pass. Code-shape check reports 21 inherited entries. New and increased entries are zero.
- NOT_RUN — Mobile, exchange, hosted inference, other frame laws, holes and continuous fit bounds. The sampled fit and native topology evidence cover the selected closed path.

Screenshots, logs and independent calculations stay outside Git. The first mechanical CAD baseline remains eight of ten accepted scenarios. Full CAD completion is unmeasured.
