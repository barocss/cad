# D2298 — Verify the imported closed capsule Drawing section

P2 [row 13](../../roadmap-rows/13.md) and [row 30](../../roadmap-rows/30.md) · [#16](https://github.com/barocss/cad/issues/16) · Base `c31b20c8d`.

- **Decision.** Qualify the centre section of the D2296 imported 2 mm wall capsule. Use the exact imported solid and the existing Drawing and SVG paths.
- **PASS, cut boundaries.** The actual longitudinal centre section contains two rings on the same body. R10 bounds are X = ±10 and Y = −10 to 50 mm. R8 bounds are X = ±8 and Y = −8 to 48 mm. The 67-point rings give signed areas 1,113.654849054595 and −840.7391033949398 mm². Their material area is 272.9157456596552 mm². The independent analytic area is `160 + 36π`, or 273.09733552923257 mm².
- **PASS, actual desktop and SVG.** Studio displays a 2:1 longitudinal section on A3. Its SVG has eight arc paths and 74 hatch lines in the section. The hatch covers both straight walls and both caps. The cavity and exterior stay clear within the sampled hatch boundary. The maximum measured inner chord sag is 0.009636351 mm. Disabling hatch removes only the hatch. Restoring hatch gives identical SVG bytes. Browser errors, downloads and source changes are all zero.
- **PASS, affected checks.** Node 22.19.0 passes 37 focused Model tests and 15 Studio tests. Diff check passes.
- **FAIL, separate uncut TOP silhouette.** The original TOP projection has a 7.6532 mm horizontal gap in model space at each cap. The measured gap is 15.3064 mm on the 2:1 sheet. The cut section remains closed. D2299 traces the uncut silhouette.
- **FAIL, initial driver.** The first run compared JSON key order before and after project opening. The corrected run compares semantic equality and then uses the canonical opened document for state checks.
- **NOT_RUN.** PDF, DXF, external STEP readers, mobile, full local suites and production builds for this evidence-only record. #16 remains open.

```sh
bash "$OUT/studio.sh" workflow
node packages/barocss-cad-model/scripts/test.mjs drawing-section-hatch drawing-round-section-hatch drawing-section-forms drawing-section-ownership drawing-section-translation
(cd apps/cad-studio && node scripts/test.mjs drawing-section-hatch-ui drawing-section-revision section-hatch section-paper-position)
git diff --check
```
