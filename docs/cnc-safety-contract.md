# CNC Safety Contract & G-Code Release Policy

**Canonical Policy Document** — This document is the single source of truth for BaroCSS CAD CAM preview, simulation, and G-code release policies (superseding legacy `README §4` references in source comments).

## 1. Core Safety Boundary

**Automated CAM previews, Z-map material-removal simulations, clearance checks, and G-code replay validators are verification aids only. They are NOT a guarantee that a CNC program is safe to run on a physical machine.**

Passing all automated checks means only that the checked geometric and modal assertions found zero violations within their simplified models. It does **not** certify physical machining safety.

### What Automated Verification Checks
1. **Z-Map Cut Simulation (`simulateCutZMap`)**: Samples the toolpath against a discretized height-field stock model (`zGrid`) to detect target-surface gouges (`gougeCount`) and rapid travel intersecting uncut stock or configured fixture boxes (`rapidCollisionCount`).
2. **Toolpath Clearance Validation (`validateCamToolpathClearance`)**: Checks rapid moves against configured fixture AABBs, tool/holder cylinder envelopes, optional Z-map stock, and combined XY+Z diagonal rapid descents.
3. **Emitted G-Code Replay Validation (`validateGCodeRapidClearance`)**: Independently parses the emitted G-code text to audit basic modal controller semantics (`G90`/`G91`, `G94` feed mode, Grbl `M6` prohibition) and re-check decoded `G0` rapid moves against fixtures and diagonal descent hazards.

### What Automated Verification Does NOT Guarantee
- Machine tool kinematics, axis travel limits, soft limits, or controller-specific G-code dialect quirks.
- Actual raw stock dimensions, material hardness, or work coordinate system (WCS / G54–G59) datum accuracy.
- Workholding, vises, clamps, soft jaws, or fixture rigidity not explicitly modeled in the fixture list.
- Spindle power, tool deflection, tool runout, tool wear, tool-length offsets (`G43`/`H`), or cutter breakage.
- Adequacy of feeds, speeds, chip evacuation, coolant/air-blast, or thermal expansion.
- Safe first-article execution without operator supervision.

## 2. Operator Responsibility & Physical Verification Procedure

The machine operator / manufacturing engineer retains full responsibility for:
- Machine setup, homing, axis limits, and controller configuration.
- Raw stock sizing, datum probing, and secure workholding/clamping.
- Tool selection, toolholder assembly, stickout measurement, and tool-length/diameter offsets.
- Reviewing feeds, speeds, depths of cut, and entry/retract strategies for the specific machine and material.

Before cutting physical stock on a CNC machine, operators should perform a staged physical check:
1. **Header & Offset Review**: Verify units (`G21`), coordinate mode (`G90`), work offset, tool number, and spindle RPM.
2. **Dry-Run / Air-Cut**: Run the program above the stock (positive Z offset) or with stock removed to confirm rapid clearance and motion sequence.
3. **Single-Block & Feed Override**: Execute initial approach, plunge, and first cutting pass in single-block mode with reduced feed/rapid override and immediate E-stop readiness.

## 3. G-Code Release Policy Gate (`#3742`)

All user-facing G-code emission paths must classify output into one of three explicit policy states recorded in both structured artifact metadata and G-code header comments:

| Policy State | `notForProduction` | Meaning |
| --- | --- | --- |
| `preview` | `true` | Unverified, failed verification, or policy-bypassed output. Always stamped with `NOT FOR PRODUCTION` header banner and metadata flag. Refused in `release` mode unless explicitly bypassed (which remains `preview` + `notForProduction: true` with audit record). |
| `verified` | `true` | All three verification checks (`zmap-simulation`, `clearance-validation`, `gcode-replay`) executed and passed (`PASS`) under preview mode. Ready for release-gate promotion, still marked preview until released. |
| `releasable` | `false` | Emitted in `release` mode with all three verification checks passing (`gougeCount === 0`, `rapidCollisionCount === 0`, `clearance.ok === true`, `replay.ok === true`) and zero policy bypasses. Evidence and G-code are bound by SHA-256 hashes (`gcodeSha256`, `evidenceSha256`, `releaseBundleSha256`) for downstream job approval (`#3711`). |

### Mandatory Evidence & Hash Binding
- Evidence uses the 5-state verification evidence vocabulary (`barocss-evidence-v1`, `#3705`): `NOT_RUN`, `SKIP`, `FAIL`, and `ERROR` can **never** promote to `PASS`.
- Every `releasable` artifact binds the emitted G-code bytes and the strict `EvidenceReport` via SHA-256 (`releaseBundleSha256`). Downstream manufacturing approval gates (`#3711`) bind operator approval to this hash; any post-verification edit invalidates the binding (`verifyGCodeReleaseBinding`).
- Explicit policy bypasses (`bypass.reason`) never upgrade an artifact to `releasable`; they remain `preview` with `notForProduction: true` and stamp the bypass reason and actor into both metadata and G-code header comments.

## 4. Agent, MCP & Skill Wording Contract

AI agents, MCP tools, CLI commands, and documentation surfaces must adhere to the following wording rules:
- **Never** state or imply that passing CAM verification means a job is "safe to machine", "crash-free on the machine", or "safety guaranteed".
- Always report verification results as measured check outcomes (e.g., `0 Z-map gouges detected`, `0 rapid collisions against configured stock/fixtures`) accompanied by the operator verification notice.
- Distinguish clearly between `preview` (`NOT FOR PRODUCTION`), `verified`, and `releasable` policy states.

### Surface Wording Audit Record
- `packages/barocss-cad-model/src/machining/cam.ts`: `NOT_FOR_PRODUCTION` banner states 2.5D preview outlines only, no G-code, no feeds/speeds, no collision check; comment references updated to `docs/cnc-safety-contract.md`.
- `packages/barocss-cad-model/src/machining/camPackage.ts`: Carries `NOT_FOR_PRODUCTION` banner and `notForProduction: true`; comment references updated to `docs/cnc-safety-contract.md`.
- `packages/barocss-cad-cae/src/cam/gcode-release-gate.ts`: Enforces `preview` / `verified` / `releasable` states, `NOT FOR PRODUCTION` watermarking, and emits `CNC_VERIFICATION_AID_NOTICE` stating verification is an aid rather than a safety guarantee.

## 5. Contract Change Review Process

Any change to this contract (`docs/cnc-safety-contract.md`) or to the release-gate invariants in `packages/barocss-cad-cae/src/cam/gcode-release-gate.ts` requires:
1. A dedicated PR clearly noting the safety-contract or gate-policy change in the PR description.
2. Explicit maintainer review confirming that the operator-responsibility boundary and mandatory verification requirements are not weakened.
3. Passing regression tests in `packages/barocss-cad-cae/test/gcode-release-gate-3742-3751.test.mjs`.
