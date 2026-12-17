# Fit-Case Schema & Agent Fastener Guide

The CAD engine maintains **no built-in fastener or fit lookup tables** (`BUILT_IN_FIT_TABLE_POLICY = 'none'`). Any fit check requires callers to load explicit, source-attributed fit-case rows.

## Schema Rules

Each `FitCaseEntry` requires:
- `id`: unique identifier.
- `family`: fastener or mating component family (used to count distinct fastener types in DFM reports).
- `source`: mandatory provenance string (standard edition, vendor datasheet, or empirical measurement reference). Entries without `source` are refused with `MISSING_SOURCE`.
- `nominalMm`: positive finite nominal dimension.
- `window`: `{ minMm, maxMm }` with `minMm <= maxMm`.
- `fitType`: `'clearance' | 'interference' | 'press' | 'position' | 'transition'`.
- `referenceDims`: positive finite mating dimensions.
- `referenceSolid` (optional): stand-in spec (`bearing`, `nut`, `insert`, `extrusion_profile`, `fastener`) for geometry checks via `ReferenceSolidGenerator`.

## Agent Design Rules

1. **Minimize fastener families**: check `fastenerFamilyCount` in `FitDfmReport` and consolidate fasteners where possible.
2. **Design at window midpoint**: start new bores/pockets at `fitWindowMidpointMm(window)` unless a specific tolerance stack requires biasing.
3. **Declare `tool_access` alongside mating features**: ensure screwdriver/driver clearance is verified against the fastener family (see intent checks).
4. **Never rely on built-in tables**: example rows from `createExampleFitCaseDataset()` (ISO 273 / 4032 / 4762, 608 bearing, M3 insert) are explicitly marked `builtInTable: false` and `user-loaded, not built-in`.

## Module Location

- Implementation: `packages/barocss-cad-model/src/analysis/fitCaseSchema.ts`
- Tests: `packages/barocss-cad-model/test/fit-case-schema.test.ts`
