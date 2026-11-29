# D2347 — Make fitted helix end edges addressable for Fillet

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `7f29e23b6`.

- **FAIL, baseline.** The fitted square helix has four edges on each cap and four longitudinal tracks. Tessellation exposes their native IDs as pick references. The solid stores no corresponding edge names. A physical click on the first terminal edge and a 0.15 mm Fillet request fail at lookup for `n1_ende0`. The kernel rejects the same authored reference.
- **Decision.** Publish each original fitted square Sweep edge ID as its name in the native producer. Existing pick and feature references now use the same string as the kernel. The regression checks all 12 unique names through a section edit and native reopen. After removing the new name properties, the reference stock B-rep matches the baseline exactly. Its strict volume is 512.5938416224651 mm³.
- **PASS, fitted terminal Fillet.** At 0.15 and 0.25 mm, terminal edges 2 and 3 produce strict genus-zero solids on the literal authored rail. Edge 2 has four retained blend faces and 23 edges. Independent samples of the native blend normals recover one centre per circular section and place each centre at the specified radius from the original cap plane. Across the four positive Node cases, 320 samples have a maximum centre spread of 8.07e−11 mm and a maximum cap residual of 1.30e−11 mm. The 32-segment quadrature volumes for edge 2 are 512.5842946064523 and 512.567514155136 mm³. The final default and 32-segment results differ by at most 1.16e−7 mm³ on that edge.
- **PASS, actual desktop and local Agent.** A physical click on the third terminal edge picks `n1_ende2`. Studio previews and applies 0.15 mm, edits the radius to 0.25 mm, then passes Undo/Redo and project Save, Close and fresh Open. Both retained volumes match the live Studio body. The local Agent reads the same reopened radius, source edge and body volume. On the first terminal edge, a separate Studio run resolves `n1_ende0`, refuses the contact, and preserves the original document through Cancel and fresh Open. The local Agent reads the original named joint and returns the same measurements as the native reader.
- **PASS, automated.** Kernel types, changed-file lint and 127 focused tests pass. The disk and quarter-arc fingerprints match. The fitted square helix fingerprint is `6917838e83bf9193` with the 12 native names. The original geometry and trims compare exactly. The full kernel suite has 3413 PASS, 0 FAIL and 2 existing SKIP. Model 40, Studio 29, affected type checks and the Studio production build pass.
- **FAIL, retained.** The first two terminal edges still refuse when their contacts run past a curved wall boundary. In an off-tree diagnostic, permitting only the two verified finite side boundaries produces a rolling tool. Its normal and exact-domain Boolean attempts both refuse the one-use edge, as the selected wall's contact cuts omit the terminal portions. A partial-clip diagnostic reaches only contacts already inside the carrier, so the effect of clipping the missing parts remains unverified. The positive Fillets also lack native parameter curves on their blend contacts. A regenerated rail that differs in two floating-point ordinates refuses the positive edge; the regression uses the literal authored source. Code shape reports the same 21 existing findings.
- **NOT_RUN.** Other fitted profiles, variable radius, curved-end contact repair, mobile, hosted inference and release.

```sh
node "$OUT/helix-terminal-fillet-probe.mjs"
node "$OUT/verify-edge-reference-geometry.mjs"
node "$OUT/all-terminal-edges.mjs"
node "$OUT/positive-result-oracle.mjs"
bash "$OUT/check.sh" focused
bash "$OUT/studio.sh" baseline
bash "$OUT/studio.sh" verified
bash "$OUT/studio.sh" positive
bash "$OUT/check.sh" full
```
