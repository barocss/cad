# D2331 — Seal two rectangular cavities inside an exact closed racetrack

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `f7c870d8c`.

- **FAIL, original capability.** Desktop Studio refuses two rectangular openings on the closed R10 mm rail with two 36 mm straights. Apply is disabled and the document is unchanged.
- **Decision.** Admit two axis-aligned rectangles centered across the radial axis. Retain each axial station and its authored side tags. Require outer cover and intervening web greater than ten rail tolerances plus the established roundoff guard. Build the original exterior and one inward closed shell per cavity. Integrate the seven positive material rectangles and compute the inertia about the actual material centre.
- **PASS, native geometry.** One solid has three shells, 48 faces, 96 edges, 48 vertices and 192 bound coedges. The exterior equals the filled model. Each cavity has twelve planes and four inward rational cylinders. All 48 transverse connections measure 0° with eight samples per edge. The maximum binding gap is 3.973e-15 mm. The 6 × 6 mm outer section contains a 4 × 1 mm cavity at axial stations −2 to −1 mm and a 2.5 × 2 mm cavity at 0 to 2 mm. The smallest cover and the web are each 1 mm.
- **PASS, material properties.** The independently integrated signed shell volumes are 4,853.946710584638, −539.3274122871842 and −674.1592653589753 mm³. Material volume is 3,640.460032938478 mm³ from native quadrature and 3,640.460032938489 mm³ from the feature. The material centre is (0, 0, 1/27) mm. Independent Gaussian integration checks the full feature inertia under signed rolls and reversed opening order. At R3,000 mm the same integration checks 2⁻¹⁸ mm covers and a web to 2e-12 relative in the feature volume and inertia. The generic native quadrature comparison allows rounding from the gross signed volumes.
- **PASS, actual desktop Studio.** Refuse cover contact, web contact and a radially displaced cavity with no document changes. Preview and Cancel preserve the input. Apply, Undo, Redo, Save, Close, reload and Open preserve the expected states. Applied and reopened native reports are byte equal. The reopened second cavity has a 0° closure. The WebGPU Y section shows both cavities at each bend. Ten display-mesh point tests distinguish cavity, web, outer wall and exterior on a straight and a bend. Browser errors, downloads and changes to 1,318 frozen source entries are zero.
- **PASS, automated.** Node 22.19.0 passes fourteen focused kernel tests, 35 Model tests and 13 Studio tests. The full kernel suite reports 3391 passes, zero failures and 2 existing skips. Kernel, Model and Studio types, kernel and Studio builds, changed-file lint and Git diff check pass. The circular and annular native records and the single rectangular cavity mass controls are byte equal to the base records.
- **FAIL, existing policy debt.** The kernel code-shape checker reports the same 21 entries. The original failed checks for an omitted test tag list and an obsolete Studio text matcher are retained. The corrected checks pass with the same production code.
- **NOT_RUN.** Paired cavity History editing, Agent approval, general path frames, downstream Boolean and Fillet, STEP, mobile and live language providers. #10 stays open for its wider acceptance scope.

```sh
bash "$OUT/studio.sh" baseline --baseline
bash "$OUT/studio.sh" verified
node --test packages/barocss-cad/test/exact-racetrack-sweep.test.mjs
node packages/barocss-cad/scripts/code-shape.mjs --check
bash "$OUT/validate.sh"
git diff --check
```
