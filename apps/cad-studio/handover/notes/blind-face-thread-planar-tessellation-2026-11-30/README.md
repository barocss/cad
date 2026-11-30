# D2369 — Tessellate the original blind-thread termination

P2 [row 11](../../roadmap-rows/11.md) and [row 30](../../roadmap-rows/30.md) · [#864](https://github.com/barocss/cad/issues/864) · Base `de556046daf110faaf3ff5ac6b7091a1e651cc14`.

The original M6×1 blind thread is 6 mm long in a 5 mm diameter, 8 mm deep hole in a 30 × 30 × 10 mm plate. The native solid passes strict checking. The planar tessellation of `th.plug.bottom` at Z4 refused before projection. This face has one loop with six coedges. At q12 the original 29-sample boundary has 16 proper chord-pair crossings. Headed Studio reports the geometry error and retains the previous model result.

## Decision

Keep the initial triangulation result for existing successes. For a failed one-ring planar face, find proper crossings between non-adjacent chords. Bisect the original native parameter intervals of refinable curved chords. Bind each interval to the specific coedge and its direction. Preserve existing samples and leave facet-bound edges intact. The shared stations invalidate and rebuild all affected face meshes. Use at most six planar refinement rounds and 262,144 chord-pair tests per tessellation. Keep the existing two-round limit for curved-face normal refinements. Require the repaired triangulation to preserve the entire directed boundary and reject unresolved crossings.

The native curves, surfaces, B-rep graph and source recipe stay the same. The repaired mesh adds boundary samples from the original curves. The projection request retains its q12 setting.

## Verification

- **PASS — diagnosis.** An unmodified main source bundle reproduces the refusal in q12 tessellation, the original camera and all four standalone standard views. An external passive trace identifies the same planar face on all six calls. Exact rational arithmetic on saved coefficients gives 16 sampled intersections. Bernstein coefficients of the two original rational conic equations along the quartic trim segments prove that the interior quartics stay on the inner side. Monotone coordinate controls and the common end vertices establish the simple native boundary. The failed initial private proof script used the wrong seam-half assumption. The final proof uses the complete outer-chain range and both actual conics.
- **PASS — native regression.** The strict solid retains 65 faces, 142 edges, 80 vertices and volume 8818.852216613706 mm³. Its serialized B-rep is byte-identical before and after. The q12 mesh has 3,948 triangles. All exact-position mesh edges have two opposite uses. The repaired face has 74 boundary samples and 72 triangles. Direct q1, q4, q8, q12 and q16 meshes and all five view requests return for the same native model. The stock, blind drill, through tap, full-depth blind tap and threaded shaft have byte-identical q12 positions, normals, indices and sampled edges across both builds.
- **PASS — source-pinned Projection consumer.** Run unchanged Projection source at `3fe7f97895cc8faccdc030ab22d9f8670276c60c` against the isolated main and candidate kernel. A scratch adapter supplies the existing internal boundary and dyadic exports that this consumer imports. Both original public requests fail on the parent and complete on the candidate at strict q12 with opaque `#dbeafe` fill. Check the coverage and all five populated views. Render the original single, small and four-view layouts to six SVG and CPU PNG assets with hidden lines off. Projection remains a separately checked consumer.
- **PASS — desktop Studio.** Before the fix, open the original model and observe the reported triangulation error. After the fix, render the editable thread, generate four views and Save and fresh Open the project. The native digest, volume and all four view payloads match after reopening. The native report also matches the original desktop inspector result. Source capsules retain all 1,349 baseline and 1,350 candidate entries. Chrome reports no page or console errors. The only download is the test's local native Save.
- **PASS — affected checks.** The focused kernel tests pass 36/36. Kernel build, Model type-check, Studio production build and scoped lint pass.
- **PASS — full kernel.** Node 22.19.0 runs 3,470 kernel tests in 458.1 s. 3,468 pass, zero fail and two existing tests are skipped.
- **FAIL — existing policy.** The same 21 inherited code-shape findings remain.
- **NOT_RUN — outside this acceptance.** Other thin-trim families, arbitrary near-tangencies, PDF, external CAD, mobile, hosted inference and release.

```sh
node --version
node "$OUT/probe.mjs" "$OUT/current.mjs" "$OUT"
python3 "$OUT/geometry-review/saved_geometry_proof.py"
node "$OUT/public-base.mjs" "$OUT/public-base" fail
node "$OUT/public-current.mjs" "$OUT/public-current" pass
bash "$OUT/studio.sh" base
bash "$OUT/studio.sh" final
bash "$OUT/check-final.sh"
```
