# D2340 — Sweep a native line-and-arc section on an open cubic rail

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#785](https://github.com/barocss/cad/issues/785) · Base `66b58b949`.

- **FAIL, original capability.** The supported cubic rail and the original D-section are present. Exact Sweep rejects the mixed profile with `OPEN_SWEEP_PROFILE`. Actual Studio leaves Apply disabled and preserves the sketch and rail.
- **Decision.** Admit one hole-free convex mixed loop with at most eight authored segments. Lines are horizontal or vertical in the sketch. Circular arcs use one to three cardinal quarter spans with rational quadratic weights per authored segment. The normalized convex loop turns once. Use the actual rational section weights and apply a common fitted affine frame to the original section poles after centering by area centroid.
- **Decision.** Enclose the entire positive-weight section control hull in a rectangle. Every original pole must bind exactly in its normalized chart on a grid with at most eight binary fractional bits. The four fitted bounding tracks use a common binary lattice. Check their exact affine relation and each stored rational wall pole against the same certified rectangle. Apply the existing source and fitted clearance gates to the enclosure. A real source fold uses actual line or arc span endpoints as witnesses. Preserve the previous square and analytic results.
- **PASS, independent geometry.** The R1 D-section has area π/2 mm². Independent integration gives authored length 128.14829315628515 mm and volume 201.2948681749283 mm³. The native evaluation gives 201.29513088956247 mm³. At 10,500 off-grid section witnesses the largest same-parameter discrepancy is 0.001183210648746176 mm. The 1,025-station report measures 0.0011854560863196024 mm against a target of 0.005 mm. Native strict checks report five faces, nine edges, six vertices, 18 bound uses and genus 0. The two quarter-arc walls retain degree 2 across and degree 5 along the rail. One authored semicircle also preserves both rational spans in one side face and the same volume. The independent mass centroid agrees within 0.005 mm. The oversized section folds at a real arc span endpoint and refuses whether the arc is authored in one segment or two.
- **PASS, desktop and local Agent.** Headed Studio rejects the real source fold with Apply disabled. It accepts the original D-section in Preview and Apply, verifies Cancel and Undo/Redo, and reopens the editable Sweep from a fresh browser page. The staged local MCP command refuses direct apply and agent self-approval. Explicit user approval in Studio produces the same native B-rep and fit report as manual Apply and fresh Open. Local MCP reads the same volume and fit from the approved file. All three receipts match byte for byte. The digest is `21ba01be67da24504c6f66e9698577e01eaa409ad8dc677f13d883372a9b52f6`. All 1,323 frozen source entries match after the run.
- **PASS, automated.** Kernel types, scoped lint and 39 focused regressions pass. Native B-rep fingerprints for straight disk, quarter-arc disk and open square helix are unchanged. The full kernel run passes 3,402 with zero failures and two existing skips. Model passes 33 and Studio passes 29. Model and Studio type checks and the Studio production build pass.
- **FAIL, retained setup and policy.** The first compile inferred the cap coedge sense as an unrestricted string. The next run identified new per-iteration allocation patterns in the code-shape guard. The final comparison matches the same 21 prior findings.
- **NOT_RUN.** Mobile, live hosted inference, external file exchange, release and general mixed section or rail admission. More general open NURBS paths remain in #785.

```sh
node "$OUT/native-baseline.mjs"
bash "$OUT/studio.sh" baseline
bash "$OUT/check.sh" focused
bash "$OUT/studio.sh" verified
bash "$OUT/check.sh" full
```
