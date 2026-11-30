# D2380 — Add the binormal frame to fitted closed cubic Sweep

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#786](https://github.com/barocss/cad/issues/786) · Base `61f59a095f76f896499775f481ec19e52d75ee63`.

## Decision

Use the rail binormal for section X and the negative principal normal for section Y. Share the existing Frenet curvature admission and the one-sided fitted wall derivatives. The section remains perpendicular to the tangent. The curvature bound applies to each extracted cubic, including between fitting stations. Use a specific refusal when the binormal cannot be established. Keep the existing fit, clearance and strict native checks.

Store `frameLaw: 'binormal'` and expose it as Binormal in creation and History. The local Agent sets `sweepFrame` to `binormal` in the revision-checked edit. The four authored side tags and existing chart intervals retain their identities. A square may have the same exterior after a quarter-turn, so verify the orientation of the named sides directly.

## Evidence

- Independent evaluation on the original nonplanar cubic and the planar control checks the two tagged wall directions, their corner coordinates and the one-sided derivatives at every authored knot. The planar control uses the shifted and scaled parameter domain [7, 15]. Both results pass strict B-rep checks and reopen with the same saved coefficients and names.
- Detect curvature zero between stations and refuse simultaneous guide input. In desktop Studio, the inflected planar rail previews with Automatic. Binormal disables Apply and preserves the document.
- Desktop Studio previews Binormal and edits a saved Frenet Sweep. The tagged south and east walls follow the independently computed binormal and negative principal normal. The reported curvature floor is 0.0005771154 per mm. The four sampled seam maxima are 0.274731, 0.273072, 0.250393, 0.273072 degrees. The nonplanar fixture retains the native tangent-plane changes from one-sided torsion.
- Undo, Redo, Save and fresh Open preserve the rail, side tags and accepted mode. The local Agent refuses a stale revision. A fresh dry run preserves the file, and explicit desktop approval produces the same native result as the History edit.

## Validation

- PASS — CAD build, 80 focused kernel tests, 9 focused Studio tests, affected ESLint, Model types and Studio production build. The Model Sweep selection passes 42 cases.
- PASS — Node 22.19.0 runs 3,490 kernel tests with `node --test --test-concurrency=3 test/*.test.mjs`. 3,488 pass, zero fail and two existing tests are skipped.
- FAIL — The inherited Model robot-collision time discrepancy and the existing 21 code-shape findings reproduce. There are zero new code-shape entries.
- NOT_RUN — Mobile, external readers, hosted inference, and rails or section families outside the admitted fitted closed cubic scope.

Evidence stays outside Git. The five acceptance items in #786 refer to D2374–D2380. The first mechanical CAD baseline remains eight of ten accepted scenarios. Overall CAD completion is unmeasured.
