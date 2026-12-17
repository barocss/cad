# CAM Post-Processor Configuration & Dialect Guide

This document describes BaroCSS CAD's data-driven CAM post-processor configuration system (`packages/barocss-cad-cae/src/cam/post-processor.ts`, schema `barocss-cam-post-config-v1`) and how to add or customize CNC controller dialects without hardcoding controller syntax inside the emitter.

## 1. Design Scope

- **In scope**: Output formatting and controller dialect rules — header/footer templates, safe-start modal blocks, program delimiters/numbering, tool-change syntax and length-offset emission, coolant codes (`M7`/`M8`/`M9`) with per-operation overrides, units (`G21` mm / `G20` inch), coordinate precision, and re-parse verification rules.
- **Out of scope**: Machine kinematic definitions (axis travel limits, feedrate limits, ATC magazine capacity). Those belong to machine-definition profiles, not post formatting configs.

## 2. Built-in Dialects (Fanuc vs. GRBL vs. LinuxCNC)

| Capability | `fanuc` | `grbl` (Stock 1.1) | `linuxcnc` (RS274NGC) |
| --- | --- | --- | --- |
| Program delimiters | `%` + `Oxxxx` | None | `%` (no `Oxxxx` required) |
| Safe-start block | `G90 {unitCode} G17` | `G90 {unitCode} G17 G94` | `G90 {unitCode} G17 G40 G49 G54 G64 P0.05 G80 G94` |
| Tool change (`M6`) | Supported (`T{n} M06`) | Unsupported (single preinstalled tool enforced) | Supported (`T{n} M6` + `G43 H{n}`) |
| Coolant modes | `off`, `flood` (`M08`), `mist` (`M07`), `both` (`M09` off) | `off`, `flood` (`M8`, `M9` off; `M7` mist disabled by default) | `off`, `flood` (`M8`), `mist` (`M7`), `both` (`M9` off) |
| Feed mode check | Optional | `G94` required before `G1` | `G94` required before `G1` |

### Key Differences: LinuxCNC vs. GRBL

1. **Tool change & tool length compensation**: Stock GRBL rejects `M6`/`M06` and requires splitting multi-tool jobs into separate single-tool files. LinuxCNC natively executes `T{n} M6` and applies tool table length offsets via `G43 H{n}`.
2. **Safe-start & path blending**: LinuxCNC uses a full RS274NGC safe-start (`G40` cutter comp cancel, `G49` length offset cancel, `G54` work coordinate system, `G64 P0.05` continuous path blending with tolerance, `G80` canned-cycle cancel, `G94` feed-per-minute).
3. **Program framing & coolant**: LinuxCNC frames programs with `%` delimiters and supports both flood (`M8`) and mist (`M7`) coolant by default, whereas stock GRBL omits `%` and only enables `M8` unless firmware is recompiled with `ENABLE_M7`.

## 3. Header/Footer Template Variables

Templates in `headerTemplate` and `footerTemplate` accept `{placeholder}` variables:

- `{programName}`: Program identifier (`options.programName` or `BAROCSS_CAM`)
- `{dialect}`: Uppercase dialect ID (`FANUC`, `GRBL`, `LINUXCNC`)
- `{postId}`: Custom or built-in post config ID
- `{units}` / `{unitCode}`: `mm`/`inch` and `G21`/`G20`
- `{policyState}`: Release gate state (`preview`, `verified`, `releasable`) injected by `emitGatedGCode`
- `{jobHash}` / `{evidenceHash}`: SHA-256 job and evidence hashes injected by `emitGatedGCode`
- `{notForProduction}`: `NOT_FOR_PRODUCTION` or `VERIFIED`
- `{coolantOff}` / `{spindleStop}`: Controller-specific shutdown M-codes

## 4. Re-Parse Validation Rules

`validateGCodeRapidClearance` reads the active `CamPostConfig` (or dialect preset) and verifies:

1. **Units (`G20`/`G21`)**: Tracks modal unit state, verifies emitted unit code matches the configured post units when specified, and converts `G20` inch coordinates back to mm (`× 25.4`) before checking fixture and holder clearance.
2. **Tool change (`M6`/`M06`)**: Flags tool-change commands when `config.toolChange.supported === false` (e.g. stock GRBL), and accepts them for Fanuc and LinuxCNC.
3. **Coolant (`M7`/`M8`/`M9`)**: Flags unsupported coolant modes (such as `M7` on stock GRBL) and verifies that active coolant is turned off with `M9`/`M09` before program end (`M30`/`M2`).
4. **Feed mode (`G94`)**: Enforces `G94` units-per-minute mode prior to `G1` feed moves whenever `config.requireFeedModePerMin` is true.

## 5. Adding a New Dialect or Custom Machine Post

1. **Custom post without modifying core code**: Call `createCustomPostConfig('linuxcnc', { id: 'haas-vf2', ... })` or deserialize a saved JSON profile with `deserializePostConfig(json)` and pass it as `options.postConfig` to `emitGCode` or `emitGatedGCode`.
2. **Adding a new built-in dialect**:
   - Add the dialect key to `CamPostDialect` in `packages/barocss-cad-cae/src/cam/post-processor.ts`.
   - Define a frozen `CamPostConfig` preset in `BUILTIN_POST_CONFIGS` specifying `safeStartBlock`, `toolChange`, `coolant.supportedModes`, `spindle`, and `requireFeedModePerMin`.
   - Add a regression test in `packages/barocss-cad-cae/test/` verifying emission, coolant/unit/tool-change formatting, release-gate header metadata injection, and `validateGCodeRapidClearance` re-parse validation.
