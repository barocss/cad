# D2305 — Verify the closed Shell of a rigidly placed capsule

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#13](https://github.com/barocss/cad/issues/13) · Base `ce3bd9699`.

- **Decision.** Qualify the existing closed uniform Shell on the D2295 original capsule after a +30° rotation about X and translation by [12, −7, 5] mm. Use the original editable placement and Shell operations.
- **PASS, native geometry.** One strict solid contains 12 faces, 20 edges and two closed shells. The positive outer volume is 16,755.160819145545 mm³. The inward volumes are −13,232.388256920181 and −10,187.137778040458 mm³. Independent inverse placement of the sampled surfaces gives R10 outside and R9 or R8 inside. Material volumes 3,522.7725622253565 and 6,568.023041105062 mm³ and the world centre [12, 10.32050807568877, 15] mm match the analytic capsule. The placed outer surfaces retain their names and sample coordinates.
- **PASS, actual desktop.** Preview, Cancel and Apply the 1 mm Shell on the selected placed body. The 10 mm wall refuses collapse. Edit to 2 mm, Undo, Redo, Save, Close and fresh Open. The reopened native digest matches byte for byte. A WebGPU centre section at X = 12 mm displays both walls and the cavity. The independent volume checks use the native solid. Browser errors, downloads and source changes are all zero.
- **PASS, affected checks.** Node 22.19.0 passes 14 focused Kernel, 16 Model and 44 Studio tests. Diff check passes.
- **FAIL, initial driver.** The seed used the pre-placement body key for its visible output. Studio correctly normalized the output to the terminal placement owner. The corrected seed and Browser selection use `b3`.
- **NOT_RUN.** Scale or shear, other placed shell families, full local suites and builds for this evidence record, external readers and mobile. #13 remains open.

```sh
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
