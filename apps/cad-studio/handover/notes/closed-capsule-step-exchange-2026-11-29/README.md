# D2296 — Exchange the closed capsule Shell through Studio STEP

P2 [row 13](../../roadmap-rows/13.md) and [row 30](../../roadmap-rows/30.md) · [#16](https://github.com/barocss/cad/issues/16) · Base `661355ec0`.

- **Decision.** Qualify the existing Studio STEP path for the original D2295 closed capsule Shell at 1 and 2 mm wall. Capture the actual export in the browser and read the same STEP bytes through Studio Open.
- **PASS, exchange ownership.** Each export contains one `BREP_WITH_VOIDS`. Its outer `CLOSED_SHELL` and inward `ORIENTED_CLOSED_SHELL(.F.)` bind two different shells. Reimport gives one strict solid with two closed, separately signed shells. The original exterior radius 10 mm and inward radii 9 and 8 mm agree with the independent capsule distance calculation.
- **PASS, independent measurements.** Both imported material volumes, 3,522.7725622253593 and 6,568.023041105086 mm³, differ from the editable originals by less than 3 × 10⁻¹¹ mm³. Total boundary areas are 7,049.733914655481 and 6,584.778201924207 mm² in both producers. Both native centres are [0, 20, 0] mm. The measured inner signed volumes stay negative.
- **PASS, actual desktop.** The loss report states that native feature history is omitted. Studio opens both STEP files as imported geometry. Browser project Save, Close and fresh Open of the 2 mm result retain the same imported B-rep digest and its WebGPU centre section. Browser errors, downloads and source changes are all zero.
- **PASS, affected checks.** Node 22.19.0 passes 37 Kernel, 23 Model and 19 Studio tests. Diff check passes.
- **FAIL, initial driver.** The copied assertion expected a parameter-loss line. The capsule recipes have no authored parameters or expressions. The corrected test checks the actual history-only loss list.
- **NOT_RUN.** External STEP readers, full local kernel and builds for this evidence record, mobile and the broader exchange issue.

```sh
bash "$OUT/studio.sh" workflow
bash "$OUT/validate.sh"
git diff --check
```
