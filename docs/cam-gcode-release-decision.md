# CAM Machine / Post-Processor / G-Code Release Gate Decision (`#4712`)

## Decision

BaroCSS opens G-code generation in **staged mode** rather than unconditional production export:

1. **Default (`preview`, `notForProduction: true`)**: Machine selection, post-processor dialect selection (`fanuc` / `grbl` / `linuxcnc`), and G-code preview text remain available to all users, always stamped with `NOT FOR PRODUCTION` (`GCODE_PREVIEW_BANNER`) and operator responsibility notice (`docs/cnc-safety-contract.md`).
2. **Verified Preview (`verified`, `notForProduction: true`)**: When all three automated verification checks (`zmap-simulation`, `clearance-validation`, `gcode-replay`) run and pass (`PASS`) under `mode: 'preview'`, the artifact is promoted to `verified` while retaining preview marking until explicitly released.
3. **Gated Export (`releasable`, `notForProduction: false`)**: Production export requires `mode: 'release'` with:
   - All three verification checks passing (`gougeCount === 0`, `rapidCollisionCount === 0`, `clearance.ok === true`, `replay.ok === true`) and zero policy bypasses.
   - SHA-256 hash binding (`gcodeSha256`, `evidenceSha256`, `releaseBundleSha256`) verified via `verifyGCodeReleaseBinding`.
   - Machine-limit validation (`validateToolpathAgainstMachine` / `validateGCodeAgainstMachine`) passing against the selected machine definition.
   - Any missing/failed check throws `CamGCodeReleaseGateError` with structured reasons; explicit `bypass.reason` keeps the output in `preview` (`notForProduction: true`) with an audit trail in both header comments and metadata.

## Rationale

- **Competitive clarity without hiding safety limits**: Showing machine/post selection and watermarked preview G-code directly answers the "no G-code" positioning gap while keeping the honest verification boundary from `docs/cnc-safety-contract.md`.
- **Reuse existing kernel modules**: All required primitives already exist in `@barocss/cad-cae/cam`:
  - `packages/barocss-cad-cae/src/cam/machine-definition.ts`: `BUILTIN_MACHINE_DEFINITIONS`, `validateToolpathAgainstMachine`, `validateGCodeAgainstMachine`
  - `packages/barocss-cad-cae/src/cam/post-processor.ts`: `BUILTIN_POST_CONFIGS`, `getBuiltinPostConfig`, `resolvePostConfig`
  - `packages/barocss-cad-cae/src/cam/gcode-release-gate.ts`: `emitGatedGCode`, `verifyGCodeReleaseBinding`, `CamGCodeReleaseGateError`, `GCODE_PREVIEW_BANNER`
- **Commercial packaging alignment**: Free/local preview and watermarked inspection stay accessible; cloud-managed job approval, signed release bundles, and audit archives can attach cleanly to `releasable` artifacts (`releaseBundleSha256`).

## Integration Flow (for `barocss/cad-studio` CAM Beta)

1. Select machine definition from `BUILTIN_MACHINE_DEFINITIONS` (or validated custom JSON via `deserializeMachineDefinition`).
2. Select post dialect (`fanuc`, `grbl`, `linuxcnc`) via `resolvePostConfig`.
3. Generate toolpaths via `@barocss/cad-cae/cam` (`buildCamJobFromFeatures` / `cam-toolpath.ts` / `cam-operations-25d.ts`).
4. Validate toolpath limits via `validateToolpathAgainstMachine`.
5. Call `emitGatedGCode` with `mode: 'preview'` for inspection or `mode: 'release'` for gated export; validate emitted G-code via `validateGCodeAgainstMachine`.
6. On refusal (`CamGCodeReleaseGateError` or machine-limit violations), block export and display the returned violation codes/messages directly.

## Out of Scope

- External G-code backplotting remains tracked separately in `#3464`.
- Automated checks are verification aids only and never certify physical machining safety (`docs/cnc-safety-contract.md`).
