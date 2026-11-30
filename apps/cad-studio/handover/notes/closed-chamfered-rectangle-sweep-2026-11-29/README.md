# D2307 — Sweep a filled chamfered rectangle around an exact closed circle

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `66ff6adc7`.

- **FAIL, original desktop.** Studio creates the R20 native circle and selects the original filled 6 × 4 mm section with four 1 mm chamfers. The exact closed-circle Sweep refuses the section. Apply stays disabled and the authored sketch and rail persist.
- **Decision.** Admit the straight convex eight-edge rectangle with four equal chamfers in the proved radial and binormal frame. Carry the complete bounds centre and original edge order on the rail. Use the existing full native revolution, half-face chart binding and strict ring checks.
- **PASS, native geometry.** The section area is 22 mm² and Pappus gives `880π` mm³. The evaluated and independently measured solid volume is 2,764.6015351590177 mm³. The centre is the rail centre. One strict closed shell of genus 1 has 16 faces, 32 edges, 16 vertices and 64 pcurve uses. The eight original side labels each bind a pair of faces. The pcurve samples lie on the independent planar, cylindrical and conical supports. Cyclic and clockwise order, translated section, reverse rail travel and radial-Y controls pass. Unequal cuts, holes, unaligned roll and axis contact refuse.
- **PASS, actual desktop.** Create the R20 rail in Sketch, convert it to the native Direct curve and use Exact closed circle. Preview, Cancel, Apply, Undo, Redo, Save, Close and fresh Open retain the exact native ring and its editable history. A separate R3 scene refuses axis contact. Browser errors, downloads and frozen source changes are zero. The display mesh retains visible straight segments around the analytic rings at close zoom.
- **FAIL, initial automated control.** The first hole-control fixture omitted the four required hole tags. The corrected fixture reaches the actual Sweep admission and receives the filled-section refusal.
- **PASS, automated.** Node 22.19.0 passed 300 Sweep, 32 Model and 10 Studio tests. The full kernel run passed 3,368 tests with zero failures and 2 existing skips. Kernel, Model and Studio type checks, changed-file lint and the Studio production build passed.
- **NOT_RUN.** General chamfers, holes in this profile, other closed curves, mobile and live Agent providers. #10 stays open.

```sh
bash "$OUT/studio.sh" baseline baseline
bash "$OUT/studio.sh" verified
bash "$OUT/studio.sh" contact contact
bash "$OUT/validate.sh"
git diff --check
```
