# CAM G-code Release Scope Decision

- **Issue**: `#4712`
- **Status**: Proposed (Gated Preview / Verified Export Policy)
- **Related Contract**: `docs/cnc-safety-contract.md`
- **Kernel Modules**:
  - `packages/barocss-cad-cae/src/cam/machine-definition.ts`
  - `packages/barocss-cad-cae/src/cam/post-processor.ts`
  - `packages/barocss-cad-cae/src/cam/gcode-release-gate.ts`

## Decision

Keep production G-code emission **gated by verification evidence** rather than either permanently disabled or unconditionally open:

1. **Preview mode (`preview`)**: Allow Studio CAM Beta users to select a machine definition (`machine-definition.ts`) and post-processor dialect (`fanuc` / `grbl` / `linuxcnc` in `post-processor.ts`) and inspect generated G-code with the mandatory `NOT FOR PRODUCTION` banner (`GCODE_PREVIEW_BANNER`).
2. **Verified mode (`verified`)**: Require passing evidence for all three automated checks enforced by `gcode-release-gate.ts`:
   - Z-map stock removal simulation (`simulateCutZMap`)
   - Toolpath clearance validation (`validateCamToolpathClearance`)
   - Emitted G-code rapid-clearance replay (`validateGCodeRapidClearance`)
3. **Release mode (`releasable`)**: Require `verified` evidence plus SHA-256 export hash binding (`computeExportSha256`) and operator acknowledgement of `CNC_VERIFICATION_AID_NOTICE`. Unverified programs are refused with explicit check failure reasons; any bypass requires a non-empty audit reason (`CamGCodePolicyBypassInput`).

## Rationale

- Prevents silent unsafe CNC output while removing the positioning gap caused by hiding already-implemented kernel machine/post/gate modules.
- Reuses the existing `barocss-cam-gate-v1` policy contract without inventing a separate studio-side gate.
- Leaves external RS-274 / Haas / Fanuc `.nc` backplotting scoped separately (`#3464`).

## Integration Flow

1. Select machine definition and post dialect in Studio CAM Beta.
2. Generate candidate program through `post-processor.ts`.
3. Evaluate `gcode-release-gate.ts` policy state (`preview` / `verified` / `releasable`).
4. Block release export and display structured failure reasons whenever any required check fails.
