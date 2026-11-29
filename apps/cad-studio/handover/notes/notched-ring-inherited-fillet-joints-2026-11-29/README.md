# D2316 — Retain the untouched circular joints of the notched ring Fillet

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `81d2cd866`.

- **Decision.** On the existing convex coaxial Fillet with one tool and a complete two-edge rim, trace the analytic Boolean when the input already has circular bindings. Require a complete result trace and exactly one source face from the stock operand for each use. Each source face must be the owner of the matching input edge. Require a unique whole-curve match and both existing input bindings. Check each current owner chart or reconstruct its binding. Restore the two uses together.
- **PASS, native geometry.** Both R0.25 and R0.35 restore 14 inherited circular edges and 28 directed uses. Twelve curves retain all coefficients. The other two keep their knots and normalized weights and differ by at most 1.307e−14 mm in their poles. The maximum sampled pcurve gap is 2.554e−14 mm at both radii. The D2315 geometry, connectivity, five notch planes, mass properties and authored nodes remain identical after excluding the added pcurves from the comparison. The result is a strict closed genus-1 body at each radius.
- **PASS, actual Studio.** Select both original R23/Z1 halves. Preview, Cancel, Apply, edit R0.25 to R0.35, Undo, Redo, Save, Close and fresh Open. In the reopened inspector, select one inherited cone and cap edge and one inherited cylinder and cone edge. Each reports eight native samples and 45° at the intended crease. Browser errors, downloads and frozen source changes are zero.
- **PASS, trace guard.** The focused regression retains both radius results across native serialization. On an unchanged pair from the actual result it refuses an incorrect same-carrier source face, a source set with two owners and an incomplete result trace. These three guard checks use controlled trace inputs. The public feature checks use the actual Fillet tool and its Boolean trace.
- **PASS, automated.** Node 22.19.0 passes 53 focused kernel, 32 Model and 11 Studio checks. Kernel, Model and Studio type checks, changed-file lint and the Studio production build pass. The full kernel run with three workers passes 3,377 tests with zero failures and two existing skips.
- **FAIL, first test drivers.** The focused guard replay first used Studio fixture tags in a separate public-Part fixture. The first desktop run required exact coefficient equality for the second joint locator, which selected neither of the two roundoff-qualified joints. The corrected checks select the recorded owners. Both runs retain their original failure records.
- **FAIL, new contacts.** The four new tool contacts still lack bindings. D2317 will evaluate their current supports and contact charts through the same traced tool. The wider #10 stays open.
- **NOT_RUN.** Other cuts and rim families, overlapping tools, variable Fillet and mobile.

```sh
bash "$OUT/studio.sh" final
bash "$OUT/validate.sh"
git diff --check
```
