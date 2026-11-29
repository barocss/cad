# D2334 — Pin the second racetrack cavity depth image and native wall inspection

P5 [row 04](../../roadmap-rows/04.md), [row 07](../../roadmap-rows/07.md) and [row 30](../../roadmap-rows/30.md) · [#789](https://github.com/barocss/cad/issues/789) · Base `969e22e5e`.

- **FAIL, original capability.** The saved D2333 proposal has no `modelReviewRevision`. Local MCP returns `MODEL_REVIEW_UNAVAILABLE` and preserves the file bytes.
- **Decision.** Bind the open depth operation and its base to the same History setter used by Studio. Verify the exact candidate document before rendering. Measure the three native shells, all four transverse stations per shell and the wall planes and cylinders. Check signed material geometry, preserved exterior and first cavity shells, and the fixed wall of the second cavity. Keep the original proposal and image revision contract.
- **PASS, local MCP.** The pinned before and after report shows depth 2 to 2.5 mm and web 1 to 0.5 mm. The first cavity remains at axial stations −2 to −1 mm. The second cavity changes from 0 to 2 mm to −0.5 to 2 mm. Pinned inspection identifies the four `B4` axial wall faces at −0.5 mm with outward normals into the cavity along +Z. Current-model inspection places the same four names at 0 mm. The 62 × 26 × 6 mm exterior and first cavity are byte equal. The old base, proposal and image pins refuse, as do an orientation mismatch and a change to the depth on a proposal with the same ID. All review calls preserve the input files.
- **PASS, independent image and native evidence.** The 73,972-byte candidate PNG and view metadata match a separate render of the manual History edit. The candidate native digest is `b1ce248ad96a9aa072a29d98e65d403105ca196339782b5b169fcb35af36e737`. Strict native quadrature reports material volume 3,471.920216598743 mm³ and signed shell volumes 4,853.946710584638, −539.3274122871842 and −842.699081698724 mm³. The maximum native binding gap is 3.973e-15 mm. Positive axial material bands verify volume and centroid without subtracting gross moments. The local review and reopen use 19 tool calls, 4,067 request bytes and 280,600 response bytes, excluding initialization and including images.
- **PASS, actual desktop Studio.** Preview and Hide preserve the accepted 2 mm depth. User approval applies the same native candidate. Undo restores the pending proposal. Redo, Save, Close, reload and Open preserve the approved B-rep. The reopened field reads 2.5 mm and the second cavity closure reads 0° with eight native samples. The WebGPU section shows both preserved cavities. Browser errors, downloads and changes to 1,326 frozen source entries are zero.
- **PASS, automated.** Node 22.19.0 passes 61 Model tests and 54 Studio tests. Model and Studio types, changed-file lint, Studio build and Git diff check pass. The native regressions cover signed rolls, cavity order, winding, global weight gauge, proposal and candidate identity, contact refusal and a thin cover and web at bend radius 3,000 mm. The existing single-cavity evidence path stays the same.
- **NOT_RUN.** Pending section rendering, live natural-language providers, STEP, mobile and a full local kernel rerun. #789 stays open for its wider workflow acceptance.

```sh
node "$OUT/baseline.mjs"
bash "$OUT/studio.sh" verified
bash "$OUT/validate.sh"
git diff --check
```
