# Bug Fix Playbook

1. **Isolate Minimal Repro (5–25 lines `.barocad`)**
   - Binary-search the failing script down to the smallest `.barocad` snippet (5–25 lines) that still triggers the exact error or invariant violation.
   - Verify whether the failure happens in forward `COMPILE`, `RT` (decompile → recompile), `CROSS_ORACLE`, or `GROUND_BBOX`.
   - For **160+ body** fixtures, run each mode (`BASE`, `CUT`, `EXP`, `VAR`) in its own Node process.

2. **Pinpoint Root Cause at `file:line`**
   - Quote the exact error string and offending `file:line` before changing code.
   - Check whether the symptom is caused by:
     - Silent fallback or default coercion (e.g., missing face match falling back to `t=1`).
     - Masked upstream diagnostics (e.g., `place ... on` overwriting `[SWEEP_GUIDE]`/`[OPEN_SWEEP_RAIL]`).
     - Dropped metadata during split/decompile (`doc.bodies`, `material appearances`, `DisplayFace.originFeatureId`).
   - Do **not** work around the failure in the test fixture or by passing `--skip-clearance`.

3. **Apply Minimal Fix**
   - Change only the code required to restore the violated invariant at its root cause.
   - Preserve public diagnostics and existing passing tests.
   - Add a targeted regression test covering the minimal 5–25 line repro.

4. **Collect Measured Evidence**
   - Run `scripts/barocad-gpu-verify.mjs` (without `--skip-clearance`) against both the minimal repro and any affected multi-body fixture.
   - Record before/after results for all 4 invariants: `COMPILE`, `RT`, `CROSS_ORACLE`, `GROUND_BBOX`.
   - Confirm no silent material/body/appearance count drift remains.
