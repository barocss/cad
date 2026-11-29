# D2343 — Bound the circular quarter Sweep end Fillet

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#787](https://github.com/barocss/cad/issues/787) · Base `3ccdc9d26`.

- **FAIL, baseline.** On the native oblique R20 bend with a 2 mm tube radius, the default 3 mm Fillet produced a strict-valid 16-face body of 378.35444050176517 mm³. The selected full rim is convex. The original solid lies in a slab of width 4 mm along the torus axis, so a ball of radius 3 mm cannot roll inside it. At radius 2 mm the inward offset collapses to the bend centerline. In headed Studio, an actual rim pick started the command at its oversized default. An immediately entered 0.2 mm value remained in evaluation through the recorded 12 second wait. An earlier 2 mm attempt also reached the recorded preview timeout. The product never applied those timed-out commands.
- **Decision.** Check the radius after expanding the native tangent chain and before constructing the rolling-ball tool. Qualify the whole selected semicircle pair, both native caps, a single closed shell and both torus sheets. Verify the positive-weight quarter-turn tensor coefficients, the complete native boundaries, their opposite half-profile coverage and outward face senses. Refuse radii at or above the tube radius within coefficient roundoff. Retain the established rolling path for smaller radii and the existing half-ring and inlet paths.
- **PASS, independent native checks.** Radius 2 and 3 mm return `CONTACT_LEAVES_FACE` with the 2 mm tube radius. Both original capped ends pass the coefficient proof. Eight mismatched selection, coefficient, orientation or topology controls decline admission to the proof. The 0.2 and 0.3 mm bodies match their pre-change B-reps byte for byte. Independent quadrature of the offset torus and blend gives removed volumes of 0.10539200604069641 and 0.2343684829971707 mm³. Native retained volumes are 394.6787839911503 and 394.5498072710087 mm³, within 3e−7 mm³ of the independent results. Both bodies pass strict validation. The largest measured residual for either geometric contact is 1.69e−7 mm on the fixture.
- **PASS, actual desktop and local Agent.** One physical rim pick produces a tangent chain across the opposite semicircle. The 3 mm default refuses with Apply disabled and the original document and history intact. The 0.2 mm value previews and applies. History edits the radius to 0.3 mm. Undo and Redo restore the right documents. Project Save, Close, reload and fresh Open reproduce the edited kernel receipt. The local CAD Agent reports the same authored feature and retained volume. Both browser capture paths keep their frozen source revisions.
- **PASS, automated.** Kernel types, changed-file lint and 49 focused regressions pass. The exact straight disk, quarter-arc and fitted square helix Sweep fingerprints match their prior values. The full kernel suite reports 3407 PASS, 0 FAIL and 2 existing SKIP. Model 40, Studio 29, affected type checks and Studio production build pass.
- **FAIL, retained.** The first desktop driver assumed that the original cap stock had 12 parameter curves. It has zero. The first post-change driver read the collapsed kernel detail. Opening that detail confirms the explicit radius limit. The code-shape guard still reports the same 21 existing findings. Neither returned Fillet has contact pcurves. The torus-side normalized normal component of the edge tangent reaches 1.07e−6 and 3.40e−6 on sampled 0.2 and 0.3 mm contacts. The continuity tolerance is 1e−7. A new UV curve alone cannot meet that tangent bound on those stored edges.
- **NOT_RUN.** Contact pcurve and continuity repair, broader arc or profile families, mobile, hosted inference, external exchange and release.

```sh
node "$OUT/baseline.mjs"
node "$OUT/default-radius-probe.mjs"
node "$OUT/contact-probe.mjs"
bash "$OUT/check.sh" focused
node "$OUT/guard-audit.mjs"
node "$OUT/volume-audit.mjs"
bash "$OUT/studio.sh" verified
bash "$OUT/check.sh" full
```
