# D2375 — Orient a closed cubic Sweep with a guide

P5 [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#786](https://github.com/barocss/cad/issues/786) · Base `2d8021a4bef38300f763611fdaab01cbaf74f406`.

## Decision

Use a closed common-weight cubic guide with the rail's authored knot vector. At each parameter, project the rail-to-guide vector into the section plane to determine the positive X axis. The normalized projected direction sets the roll. Its derivative sets the fitted corner tangents. Require matching velocity and acceleration at guide joins. Test the cross-product Bernstein hull to certify a nonzero transverse direction over each interval, including between fit stations. Retain the cyclic clearance and native-ring checks.

Use four fitted carriers per authored span in guided mode. A guide replacement keeps the longitudinal face and edge intervals. Store the guide coefficients with the recipe. Studio can choose a visible Direct guide and replace it in History. The local Agent checks the guide and rail revision on creation. Guide edits check the current part and guide revision.

## Evidence

- Both guides use the D2374 nonplanar rail and 2 mm square. Their offsets vary with the rail coordinates. The conservative transverse bounds are 6.95338 mm and 10.58961 mm. A tangent guide and a guide with a mismatched closing derivative are refused. One tangent test falls between the normal fit stations.
- Each result is one strict-valid genus-one shell with 64 faces and 128 edges. The four seam edges keep their identities and measure 0° in Studio. The edge/surface gap is 0 mm. The primary and alternate fits report 0.0007423 mm and 0.0006503 mm against 0.01 mm.
- A separate Bernstein evaluation checks 8,193 stations per guide. The largest corner deviation is 0.00074445 mm. The largest sampled section-axis error is 0.00048902 rad. These are sampled fit observations.
- In desktop Studio, the tangent guide leaves Apply disabled. The primary guide previews and applies. History replaces it with the alternate guide and changes the native result. Undo, Redo, Save and fresh Open keep the original rail and the selected guide. The saved guide is a coefficient snapshot.
- Local MCP refuses a stale guide revision. A fresh guide revision produces an unapplied proposal. After explicit approval in Studio, the candidate matches manual Apply. The saved result gives the same fit and guide bound through local MCP.

## Validation

- PASS — 70 focused kernel tests, 9 Studio tests, changed-file lint, Model types and Studio build. The Model Sweep selection passes 42 cases.
- PASS — Node 22.19.0 runs 3,480 kernel tests in 504.8 s. 3,478 pass, zero fail and two existing tests are skipped.
- FAIL — The same inherited Model robot collision test fails on the frozen baseline and candidate. Code-shape reports the same 21 inherited entries. An earlier candidate recorded two extra spread-in-loop findings. The final implementation removes both and repeats the desktop and kernel checks.
- NOT_RUN — Mobile, exchange, hosted inference and the other frame laws. General continuous fit bounds remain unqualified.

Screenshots and independent calculation products stay outside Git. The first mechanical CAD baseline remains eight of ten accepted scenarios. Whole-CAD completion is unmeasured.
