# D2319 — Sweep a filled disk around an exact closed racetrack

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `21f919b8a`.

- **FAIL, original kernel.** The 30 mm straight and 10 mm quarter arc pass as an open control at 574.3832064525619 mm³. The full closed rail with the same 2 mm disk refuses with `CAPABILITY`. The rail has two 30 mm straights and two equal semicircles. Its original positions and forward tangents meet at all six span joins.
- **Decision.** Admit the six-span quadratic layout after comparing the full poles and weights and checking each forward tangent and the closing seam. Require the existing radius and coordinate limits and positive clearance between the disk and bend axis. Build the four cylindrical and four toroidal charts and all shared boundaries in the local rail frame. Assign both directed pcurves directly to each shared edge. The two straights occupy a slab and remain separated by twice the radial clearance. Each semicircular end stays on its own side of this slab. Adjacent pieces share only their cross-sections.
- **PASS, native geometry.** One cap-free genus-1 shell has eight faces, sixteen edges, eight vertices and 32 bound coedges. Full chart boundary coefficients match the edge coefficients. The test exercises all six stored seam starts in both directions with nonuniform knots, a common weight scale and oblique placement. Short straights remain valid. Open, skew, reversed handle, changed quarter weight, over-limit radius and axis-contact cases refuse. The existing bore refusal remains for this new path.
- **PASS, volume and joints.** The independent swept volume is `πr²(2L + 2πR)` and the centroid is the rail symmetry centre. The 30 and 36 mm straight lengths give 1,543.5505889486979 and 1,694.3470363210076 mm³ in the solid. The independent formula and native quadrature agree within 1e−7 mm³ at those lengths. The largest sampled joint angle is 1.273e−14 degrees. The largest sampled chart gap is 3.553e−15 mm. The tangent joins still have a transverse curvature difference.
- **PASS, actual Studio.** Select the existing Direct rail and filled circle. Preview, Cancel and Apply. Refuse the open-seam candidate with the accepted solid still visible. Replace the copied rail in History, Undo, Redo, Save, Close and reopen. The reopened native result matches the edited result and the closure inspector displays 0° with eight samples. The profile and source curves stay the same. Browser errors, downloads and frozen source changes are zero.
- **PASS, automated.** Node 22.19.0 passes three focused native tests, 33 Model checks and 11 Studio checks. Kernel, Model and Studio type checks, changed-file lint and the Studio build pass. The full kernel run with three workers passes 3,380 tests with zero failures and two existing skips.
- **FAIL and correction.** The first Studio run created the valid solid but found no Edit Sweep path action for this exact rail. History now admits the existing simple two-node racetrack document and requires the replacement to pass strict native checks. The first Model test used labels without the imported object suffix. The final test uses object IDs and names. The existing kernel code-shape check reports 21 violations. A read-only comparison with the base commit reports the same 21 entries.
- **NOT_RUN.** Bore on this path, other closed rail shapes, downstream Boolean and Fillet, STEP, live Agent and mobile. The broader #10 stays open.

```sh
bash "$OUT/focused.sh"
bash "$OUT/studio.sh" final
bash "$OUT/validate.sh"
git diff --check
```
