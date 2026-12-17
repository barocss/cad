# CAM G-code Release Policy Decision Record

- **Status**: Adopted (preview-by-default, gated release)
- **Related Tracking**: #4712
- **Safety Contract**: `docs/cnc-safety-contract.md`
- **Kernel Workflow Entry**: `packages/barocss-cad-cae/src/cam/gcode-workflow.ts`

## Decision

BaroCSS CAD does **not** expose unverified direct G-code export. Instead, CAM output is opened through a single gated workflow combining machine selection, post-processor selection, pre-emission machine validation, and the `gcode-release-gate` policy:

1. **Preview mode (default)**: Always available. Emits G-code with `policyState: 'preview'`, `notForProduction: true`, and the `NOT FOR PRODUCTION` banner. Missing or failed verification evidence is recorded in `blockingReasons` rather than silently omitted.
2. **Release mode (gated)**: Requires all of the following before emission succeeds:
   - Selected machine exists and has `reviewStatus === 'approved'`.
   - Every toolpath passes `validateToolpathAgainstMachine` with zero error-level violations.
   - All three verification checks inside `emitGatedGCode` pass (Z-map stock simulation, rapid/holder clearance, and G-code replay).
   - Emitted G-code passes `validateGCodeAgainstMachine` with zero error-level violations.
3. **Explicit refusal**: If any gate fails in `release` mode, `runCamGCodeWorkflow` returns `{ ok: false, stage, code, reasons, ... }` without returning releasable G-code. Callers must display the refusal stage and reasons verbatim.
4. **Audit bypass**: Any bypass passed to `emitGatedGCode` remains `policyState: 'preview'` with `notForProduction: true` and an embedded audit record.

## Studio Integration Contract

Studio CAM Beta should replace its static preview-only gate notice by calling `runCamGCodeWorkflow` with:

- User-selected machine (`desktop-grbl-3018`, `haas-vf2-fanuc`, `linuxcnc-mill-3axis`, or custom `CamMachineDefinition`).
- User-selected post dialect (`grbl`, `fanuc`, `linuxcnc`, defaulting to the machine's `postDialect`).
- Requested mode (`'preview'` by default; `'release'` only when verification evidence is attached).

## Out of Scope

- External G-code backplotting and multi-dexel stock simulation are tracked separately (#3464).
- Billing or cloud-tier gating of release exports is a product decision outside the kernel safety contract.
