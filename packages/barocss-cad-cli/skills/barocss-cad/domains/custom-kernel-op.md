# Custom Kernel Op Lifecycle & Refusal Rescue Loop

Use the local MCP lifecycle tools to safely develop, sandbox-test, and promote custom kernel op rescue candidates when the production baseline returns a typed refusal.

## Loop Procedure
1. **Capture Refusal Case**: Call `kernel_op_capture_refusal` when a kernel op throws a typed refusal (for example `RADIUS_EXCEEDS_FACE`) to save a reproducible `RefusalCaseBundle` (`op`, `refusalCode`, `refusalMessage`, `input`).
2. **Verify Reproducibility**: Call `kernel_op_replay_refusal` with the bundle to confirm the baseline reproduces the same `refusalCode`.
3. **Register Candidate**: Call `kernel_op_register_candidate` with a unique `id`, target `op`, `targetRefusalCodes`, and pure candidate JavaScript source code (no `fs`, `net`, `http`, `fetch`, `process`, or `require`).
4. **Run in Isolated Sandbox**: Call `kernel_op_run` in `rescue` or `shadow-compare` mode. Candidate code executes inside a hardened Worker thread with timeout and memory limits.
5. **Inspect Reports & Promotion Gate**: Call `kernel_op_get_reports` to inspect `ShadowDiffReport` entries and rescue success rate, then call `kernel_op_evaluate_promotion` before promoting any candidate to `override` mode.
