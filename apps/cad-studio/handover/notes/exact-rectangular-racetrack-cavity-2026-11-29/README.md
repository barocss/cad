# D2327 — Seal one centered rectangular cavity inside a closed racetrack

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `61617a004`.

- **FAIL, original capability.** Desktop Studio refuses Exact Sweep for the 4 × 2 mm outline with one centered 2 × 1 mm rectangular opening on the closed R10 mm rail with two 36 mm straights. Apply is disabled and the document is unchanged.
- **Decision.** Require one centered, axis-aligned opening and cover greater than ten rail tolerances before and after centering. Use the same signed frame for both sections. Keep each authored side tag on its own edge for either winding. Add a second closed shell with inward faces. Keep the original edge parameter directions and exterior geometry.
- **PASS, native geometry.** One solid has two closed shells, 32 faces, 64 edges, 32 vertices and 128 bound coedges. The exterior matches the filled D2326 result. The cavity has twelve planes and four rational cylinders with inward normals. Its 16 transverse edges measure 0° and its 16 longitudinal edges measure 90°. The maximum measured binding gap for the Studio shape is 3.973e-15 mm.
- **PASS, material properties.** The exterior and cavity give signed native volumes of 1,078.6548245743684 and −269.66370614359147 mm³. The material volume is 808.9911184307753 mm³. Integrate the remaining material directly to avoid cancellation in the feature mass and inertia. Independent Gaussian integration over four disjoint bands agrees with the feature volume and inertia to 2e-12 relative in the large thin-wall controls. For a representative wall of 3e-6 mm with a 3,000 mm bend radius, the previous mass candidate differed by 2.39e-8 relative in volume. The feature now agrees with the independent result. Generic whole-B-rep quadrature still cancels the large signed shell integrals and differs by 4.66e-7 relative in this control. Comparisons of that independent path use a rounding allowance based on the gross volumes.
- **PASS, desktop Studio.** Refuse wall contact and an off-center opening with no document changes. Preview, Cancel and Apply. Undo, Redo, Save, Close, reload and Open preserve the expected states. The reopened B-rep matches the applied B-rep. The measured inner closure reads 0°. A WebGPU Y section shows the same cavity at both bends. Six display-mesh point tests classify the cavity, wall and exterior on one straight and one bend. Browser errors, downloads and changes to the frozen source are zero.
- **PASS, automated.** Node 22.19.0 passes eleven focused kernel tests, 35 Model tests and 13 Studio tests. The full kernel suite reports 3388 passes, zero failures and 2 existing skips. Kernel, Model and Studio types, kernel and Studio builds, changed-file lint and Git diff check pass. Three existing circular and annular regression records are byte equal.
- **FAIL, existing policy debt.** The kernel code-shape checker reports the same 21 entries.
- **NOT_RUN.** Cavity dimension editing, local Agent approval, other hollow sections, downstream Boolean and Fillet, STEP, mobile and live language providers. #10 stays open for its wider acceptance scope.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
node --test packages/barocss-cad/test/exact-racetrack-sweep.test.mjs
node "$OUT/thin-wall.mjs"
node packages/barocss-cad/scripts/code-shape.mjs --check
bash "$OUT/validate.sh"
git diff --check
```
