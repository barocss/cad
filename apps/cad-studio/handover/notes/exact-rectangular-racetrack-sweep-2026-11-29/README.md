# D2326 — Exact filled rectangular section on a closed racetrack

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `afa396a12`.

- **FAIL, original capability.** Desktop Studio refuses Exact Sweep for the filled 4 × 2 mm rectangle on the closed rail with R10 mm ends and two 36 mm straights. Apply is disabled and the document is unchanged.
- **Decision.** Reuse the certified planar rail and the shared cap-free shell builder. Center the rectangle on the path and preserve its signed radial or axial roll and side names. The four curved radial faces are rational cylinders. The eight straight walls and four trimmed bend faces use affine planes. Each affine bend chart carries the original rational boundary knots and weights. Reject a rectangle with roll outside the bend frame or radial half-width that does not clear the bend axis.
- **PASS, geometric controls.** One closed genus-1 shell has 16 faces, 32 edges, 16 vertices and 64 bound coedges. All 16 transverse joins measure 0°. The 16 longitudinal edges measure 90°. Independent volume and inertia agree across both travel directions, all six authored seam stations and four signed axis orientations. An oblique section with 12 mm axial half-height clears an R10 mm bend. Native quadrature uses the B-rep surfaces and trims. Three previous circular and annular B-rep and mass records are byte equal.
- **PASS, desktop Studio.** A tight R1.5 mm bend refuses before Apply. Preview and Cancel preserve the original document. Apply creates a 4 × 2 mm section. History Width changes it to 5 × 2 mm. Undo, Redo, browser-project Save, Close, reload and Open preserve the expected states. Reopened native geometry matches the edited result. The closure reads 0°. Material and native volumes agree with section area × (72 + 20π) mm to within 1e-8 mm³. Native volumes are 1,078.6548245743684 and 1,348.3185307179558 mm³. The largest measured binding gap is 5.03e-15 mm. Browser errors, downloads and frozen source changes are zero.
- **PASS, automated.** Node 22.19.0 passes eight focused kernel tests, 35 Model tests and 13 Studio tests. The full kernel suite reports 3385 passes, zero failures and 2 existing skips. Kernel, Model and Studio types, kernel and Studio builds, changed-file lint and Git diff check pass.
- **FAIL, existing policy debt.** The kernel code-shape checker still reports 21 existing entries. The set of entries is unchanged.
- **Limits.** The displayed bend uses the viewport's usual tessellation. The exact circle carriers and shared chart checks qualify the stored shape. The rectangular cavity, general frame laws, other paths, downstream Boolean and Fillet, STEP, mobile and live language providers are **NOT_RUN**. #10 stays open for its wider acceptance scope.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" accepted
node --test packages/barocss-cad/test/exact-racetrack-sweep.test.mjs
node packages/barocss-cad/scripts/code-shape.mjs --check
bash "$OUT/validate.sh"
git diff --check
```
