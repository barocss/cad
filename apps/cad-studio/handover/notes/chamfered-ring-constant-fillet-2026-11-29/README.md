# D2311 — Verify the existing constant Fillet on a full chamfered-ring rim

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#10](https://github.com/barocss/cad/issues/10) · Base `3d4682d58`.

- **Decision.** Measure the existing coaxial constant-radius Fillet at the complete R23 and Z1 junction of the exterior cylinder and the chamfer. Use the original D2307 ring and pick both semicircles. The existing geometry solves the verified case.
- **PASS, native geometry.** A 45° meridian corner gives a tangent distance of `r tan(π/8)`. The independent volume uses the revolution of the removed meridian area. At R0.25 mm the expected and actual volumes are 2,764.4073417522463 and 2,764.407341751829 mm³. At R0.35 mm they are 2,764.221015712247 and 2,764.2210157338327 mm³. Both strict results are one closed genus-1 body. The two blend faces meet the meridian oracle at 25 samples per face. Samples on all four circular contacts meet their independent radius and height checks.
- **PASS, actual Studio.** Pick both original half-circles in the canvas, Preview, Cancel and Apply. Edit Radius from 0.25 to 0.35 mm in History. Undo, Redo, Save, Close and fresh Open preserve the expected native solid. The reopened Radius field shows 0.35 mm. No browser errors, downloads or frozen source changes.
- **FAIL, measurability.** All four new circular contacts have neither pcurve at both radii. In a fresh Studio session the native edge inspector reports the missing parameter curve on one cylinder and blend contact. This evidence starts D2312. The successful geometry and saved-state checks remain valid.
- **Next proof.** The two cylinder and blend contacts match complete clamped boundaries in the saved R0.25 result. The other two contacts land on interior isocurves of the cone charts. Their larger coefficient residuals require a different proof.
- **PASS, automated.** Node 22.19.0 passed 25 focused Fillet tests, both desktop driver syntax checks and Git diff check.
- **NOT_RUN.** Other rings, other radii, downstream changes, full local suite at this evidence-only commit and mobile. Wider #10 acceptance remains open.

```sh
bash "$OUT/studio.sh" baseline
bash "$OUT/studio.sh" verified
D2311_SOURCE_FROZEN=1 node "$OUT/inspect-contact.mjs" "$OUT/desktop-contact"
bash "$OUT/focused.sh"
git diff --check
```
