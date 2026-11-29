# D2339 — Admit the safe side of the open Sweep curvature limit

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `6f37e407d`.

- **FAIL, original capability.** D2338 refuses the short-helix square 0.000001 mm below the minimum curvature radius. Desktop confirmed the clearance rejection and the distinct source fold 0.000001 mm above the radius. Both previews leave the source unchanged.
- **Decision.** Keep both existing clearance checks as the fast path. For one original polynomial cubic span, prove `|d|⁶ − (radius + tolerance)² |d × a|² > 0` from its exact binary64 coefficients and 13 weighted Bernstein coefficients. This retains the linear tolerance and rules out a local source fold throughout the rail. Existing inter-section disjointness checks still apply.
- **Decision.** If the original fitted check cannot separate two ranges, use the actual four corner tracks to test all seven principal minors of the bilinear volume chart with one invertible output frame. Exact knot insertion preserves the current fit. Each span uses a positive longitudinal derivative scale. Strict tensor Bernstein positivity proves global injectivity under the [Gale–Nikaido theorem](https://doi.org/10.1007/BF01360282). The fallback has at most three fitted spans, 500,000 counted integer operations and 16,384 bits per checked integer. An unproven result still refuses. The candidate retains the original caps, sampled fit target and strict native checks.
- **PASS, source and fitted shape.** The authored radius is 20.540088761944496 mm. At −0.000001 mm the source Jacobian divided by rail speed is bounded below by about 4.86853e−8. The original input at +0.000001 mm has a negative initial Jacobian and returns `SWEEP_SELF_INTERSECTS` even though its approximated chart would pass. A third input at −0.00000005 mm stays within the preserved clearance floor and refuses.
- **PASS, desktop and independent geometry.** Studio accepts the original below-limit square. Preview and Cancel leave the document unchanged. Apply, Undo/Redo and Save followed by a fresh Open preserve the same editable B-rep digest `120b31a1901785efafee924d20e36724b4d1e8be3fe84ecf8507f896b7a77229` with six faces, 12 edges and 24 bound uses. Desktop native volume is 6758.14380397238 mm³. Independent source integration gives 6758.143805745465 mm³ for the original square and rail. The three-span fit reports a sampled deviation of 0.00000013172153231137407 mm against 0.01 mm. An independent rational replay on the actual desktop output verifies all lower principal-minor coefficients and 405 determinant coefficients. The minimum determinant coefficient is 0.0011435823481939413 mm³ per native rail parameter. All 1,322 frozen source entries match after the desktop run.
- **PASS, automated.** Kernel types and scoped lint passed. The 37 focused tests include a collapsed fitted section and a rotated chart where positive determinant alone cannot pass the principal-minor proof. Straight, quarter-arc and full-turn open helix keep their prior B-rep fingerprints. The full kernel run passes 3,400 with zero failures and two existing skips. Model passes 33 and Studio passes 29. Both application type checks and the Studio production build pass.
- **FAIL, retained setup and policy.** The first policy check identified one new spread-based maximum. The final check matches the same 21 prior findings. The first external coefficient export treated the Studio sketch index as a native feature ID. The final replay uses the actual Studio snapshot build and checks its original digest.
- **NOT_RUN.** Hosted inference, mobile, exchange and release. Other native profile families and broader open NURBS admission remain in #785.

```sh
bash "$OUT/studio.sh" baseline
bash "$OUT/check.sh" focused
bash "$OUT/studio.sh" verified
node "$OUT/actual-track-inspector.mjs" "$OUT/desktop-verified/native-applied-doc.bcad"
python3 "$OUT/exact-cert.py"
python3 "$OUT/pmatrix-cert.py"
bash "$OUT/check.sh" full
```
