# D2297 — Keep the wraparound Fillet through a four-wall Draft edit

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#12](https://github.com/barocss/cad/issues/12) · Base `88a9fd088`.

- **FAIL, base desktop.** Pick and apply R0.5 on the added native corner `n1.side0|n1.side5`. Editing the four-wall Draft from +10° to −12° at Z = 4 mm refuses the original owner with `REFERENCE_MOVED`. The accepted solid and authoring history remain intact.
- **Decision.** Admit the D2294 four-wall selection to the D2291 angle-only proof. The original native topology, chart IDs, distinct planar owners, cap endpoints and previously stored signature still determine whether to refresh the reference. The saved Fillet name and radius persist.
- **PASS, independent geometry.** Let `t = tan(angle)`, `D = sqrt(1 + 2t²)` and `β = acos(t²/(1 + t²))`. The live original edge lies on `[(z−4)t, (z−4)t, z]`. The R0.5 cylinder axis is parallel to `[t,t,1]`. Signed volumes 34,058.82129654666 and 57,799.76535022892 mm³ agree with subtracting `40 × 0.5² × (1 − Dβ/2)` from the independently integrated four-wall Draft. Centres of mass agree with the independent wedge moment within 10⁻⁹ mm. The exact cylinder, planar tangencies and cap endpoints pass. The existing fitted cap curves have a maximum sampled radial error of 1.166 × 10⁻⁷ mm within the stored 10⁻⁶ mm edge tolerance.
- **PASS, actual desktop.** Fillet Preview, Cancel and Apply use the wraparound owner. A +16° Draft collapse refuses. The −12° edit, Undo, Redo, Save, Close and fresh Open retain the same Fillet node and native digest. The numeric History edit returns to the original +10° result. Browser errors, downloads and source changes are all zero.
- **PASS, automated.** Node 22.19.0 passes 40 Kernel, 58 Model and 18 Studio focused checks. Model and Studio types, lint and production build pass. A local structured proposal test previews the same wraparound edit while the accepted base stays intact.
- **NOT_RUN.** Live provider, full kernel on this Model change, mobile and broader vertex and multi-face Fillets. #12 remains open.

```sh
D2297_BASELINE=1 bash "$OUT/studio.sh" baseline
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
