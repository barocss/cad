# D2373 — Join a Loft outline to its native circular rim

## Decision

Use the native tangency at a bound rear-facing planar cap of the supported smooth Loft. Keep the original rim arc and the sampled interior silhouette. Replace its boundary crossing only when the retained mesh stations and the unique boundary triangle edge refer to the original circular carrier. This is P2, rows 11 and 30, [issue #820](https://github.com/barocss/cad/issues/820#issuecomment-7262927220).

## Reproduction

- Base `035efd1b03464e4194aec919c06638548bdfc562`, Node 22.19.0. Use the original smooth radius-8 circle at Z0, half-size 5 square at Z8 and radius-4 circle at Z14 from `part-model.test.mjs`. The strict check passes with six faces, twelve edges and maximum edge/surface gap 1.7764e-15 mm. The computed volume is 1490.4852306571 mm³.
- Camera position `[340,-420,300]`, target `[65,0,65]`, up Z, q12, 900×700/padding40, hidden lines off. The base CPU PNG matches the issue image by SHA-256. Lower-left and lower-right endpoint separations reproduce at 7.944567 and 7.552291 px. The native and q12 mesh data match before and after the change.
- A read-only trace has byte-identical raw output. The right inner chord probes meet side0 triangle 324 ahead of the probe. The left probes meet side2 triangle 2138. The exact rim points avoid these particular discrete covers. Unconditionally probing the exact rim crosses past the actual tangent and reveals part of the rear arc.
- Independent exact binary64 coefficient analysis gives simple roots at native u≈0.53361885492588 and u≈0.22189427896660. Separate native ray checks prove that the original u=.52 and .24 curve points are clear outside their 1e-7 mm edge tolerance. Opposite witnesses u=.55 and .20 have forward hits about 0.4613 and 0.5254 mm away.

## Result

- The binder checks a closed solid, its reciprocal cap/side joint, the original rectangular wall trim, a supporting cap plane, and the first interior control row. The exact sign coefficients of a degree-five homogeneous determinant admit a single simple horizon root. The common native carrier supplies the rim transition and the boundary crossing. The new endpoints are within 5.2e-10 px in the issue camera. Rear points enter the solid at the joint. Native front points still run through the triangle visibility test. A real foreign solid in front covers the witness and the same solid behind leaves it visible.
- Actual desktop Chrome Studio opens the original editable four-feature model and renders the four Drawing views with hidden lines off. In the standard isometric camera the two separations change from 0.012913 and 0.186512 mm to less than 1e-9 mm. Toolbar Save and fresh Open retain all four views and the same strict native result.
- This scope covers the two lower circular joins. The upper seam observation, the STEP vase's interior contour, general native surface contours and visible faceting are separate parts of #820.

## Validation

- PASS — CAD package build, changed-file ESLint, and 134 focused kernel tests. Model types, 15 related Drawing tests and Studio production build pass.
- PASS — Node 22.19.0 runs 3,476 kernel tests in 466.4 s. 3,474 pass, zero fail and two existing tests are skipped.
- FAIL — `node packages/barocss-cad/scripts/code-shape.mjs --check` reports the same 21 inherited diagnostics with zero new or increased entries.
- NOT_RUN — Mobile, PDF, other contour families and general exact continuous HLR.

The issue contains the before/after and reopened scenes. Images, traces and independent coefficient evidence are kept outside Git. The first mechanical CAD baseline remains eight of ten accepted scenarios. Whole-CAD completion is unmeasured.
