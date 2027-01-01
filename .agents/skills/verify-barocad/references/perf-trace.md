# Performance Trace Playbook

Never guess the bottleneck from code reading alone. Measure with `node --cpu-prof` before and after every optimization.

## Lessons from `#6484` & `#6544`

- A slow `compile` or `RT` is not always the B-Rep kernel or decompiler.
  - In `#6544`, `RT` grew `21.6s -> 142.8s` (`6.6x`) from `81b -> 199b`, while pure `recompileNoChecks` only grew `3.70s -> 6.97s` (`1.88x`). Over `94%` of the runtime was `computeAssemblyConnectivity` inside `check floating_parts == 0`.
  - Meanwhile, `#6484` (`tryExtraNodeSlice`) did not even appear in the top 20 frames on that specific `cf162`/`cf190` workload.
- Always isolate phases (`jsonClone`, `decompile`, `recompileNoChecks`, `isolatedCheckCost`, `clr`, `render`) instead of attributing end-to-end latency to one suspect.

## Measurement Workflow

1. **Capture Baseline**
   - Run the target workload in a clean, separate Node process (mandatory for 160+ body assemblies, one process per mode) with `node --cpu-prof`.
   - Never pass `--skip-clearance` to hide clearance cost; measure it explicitly.
   - Record total wall time per phase and top functions with both **`Self %`** and **`Total %`** (plus exact `file:line`).

2. **Target the Dominant Measured Frame**
   - Fix the highest-cost verified frame first (e.g., missing broadphase cutoff in `O(N^2)` loops, hot-loop temporary allocations causing GC spikes).
   - Keep changes scoped so the before/after delta is attributable.

3. **Capture After Profile & Compare**
   - Re-run the exact same command, fixture, and separate-process mode setup with `node --cpu-prof`.
   - Present a concise comparison table:

| Phase / Frame (`file:line`) | Before (`ms` / `Self %` / `Total %`) | After (`ms` / `Self %` / `Total %`) | Delta |
| :--- | :--- | :--- | :--- |
| `<phase or function>` | — | — | — |

4. **Verify Correctness Invariants**
   - Confirm `COMPILE`, `RT`, `CROSS_ORACLE`, and `GROUND_BBOX` still pass with identical geometry and counts.
