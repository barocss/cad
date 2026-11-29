# D2303 — Retain the five-wall Draft wraparound Fillet

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#12](https://github.com/barocss/cad/issues/12) · Base `44fcd3587`.

- **FAIL, base desktop.** A constant R0.5 Fillet applies on `n1.side0|n1.side5` of the D2300 five-wall Draft. Draft History +10° to −12° then refuses with `REFERENCE_MOVED`. The current rounded solid stays intact.
- **Decision.** Admit five selected walls to the existing signed reference proof for this original six-wall stock. The original topology, chart and curve identities, two support owners, original cap levels and old edge signature still determine the binding. The accepted update changes only the Fillet signature for that native corner.
- **PASS, native geometry.** The measured +10° and −12° volumes are 32,663.451239708338 and 60,015.051603781474 mm³. Independent subtraction of the rounded wedge gives 32,663.451239739134 and 60,015.05160380352 mm³. The centres agree within 10⁻⁷ mm. The R0.5 cylinder, both tangent borders and planar cap endpoints pass. The largest sampled trim deviation is 1.166 × 10⁻⁷ mm against the stored 10⁻⁶ mm limit.
- **PASS, actual desktop.** Confirm Preview, Cancel and Apply on the original corner. Confirm +12° collapse refusal and the valid −12° edit. Undo, Redo, Save, Close and fresh Open preserve that result and its exact native digest. The numeric History field restores the exact +10° result and the same Fillet node. Browser errors, downloads and source changes are all zero.
- **PASS, affected checks.** Node 22.19.0 passes 41 focused Kernel, 59 Model and 18 Studio tests. A local structured Agent proposal previews the same signed edit under the existing revision and review rules. Model and Studio types, affected-source lint and production build pass.
- **NOT_RUN.** Full local Kernel on this Model change, live provider, other Fillet profiles and mobile. #12 remains open.

```sh
D2303_BASELINE=1 bash "$OUT/studio.sh" baseline
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
