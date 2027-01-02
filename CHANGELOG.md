## 0.5.164 (2027-01-02)

### Added
- **@barocss/barocad**: Add zero-dependency lexer (`tokenize`, `tokenizeStatement`, `stripLineComment`), recursive-descent AST parser (`parse`, `parseStatement`, `parseWithRecovery`, `resolveStatementForLine`), and unified expression AST (`parseExpr`, `collectExprIdentifiers`, deeply-frozen 512-entry LRU cache with iterative O(1)-stack evaluation) (#6625, #6626, #6688, #6691).
- **@barocss/barocad**: Add canonical AST formatter (`formatScript`, `formatProgram`, `formatStatement`, `formatValueExpr`), static & semantic linter (`lintScript`, `validateStatement` covering 181 `CommandSpec` commands, 46 `BAROCAD_SUBCOMMAND_KEYS` sub-block allowlists, 46 compiler-verified `CommandSpec.enums` schemas, duplicate declarations, and template/sketch reference checks), and deterministic zero-LLM auto-repair & agent preflight (`repairScript`, `preflightScript`) with comment-preserving surgical span edits (#6627, #6656, #6693, #6694).
- **@barocss/barocad**: Add first-class `scale`, `defeature`, `rectangular_feature_pattern`, and `split_line` (intersection/silhouette/projection) commands with lossless decompiler round-trips and `with` block support (#6631, #6633, #6634).
- **@barocss/barocad**: Externalize all 17 AI system & domain prompts into `prompts/*.md` as Single Source of Truth with automated `sync-prompts --check` CI parity (#6625, #6626, #6628).

### Changed
- **@barocss/barocad**: Complete 20-phase DSL compiler overhaul: replace all ad-hoc `text.match(` compiler regexes (`0` remaining) with single-frontend AST partitioning (`programPartition.ts`) and lexer-backed dispatch (`astDispatch.ts`), centralize all 181 commands and 46 sub-block allowlists into modular `src/compiler/specs/*.ts` (`0` scattered `VALID_*_KEYS`), remove all legacy `wave*` file/symbol names, propagate structured `kernelCode` + `KernelDiagnostic` into table-driven refusal diagnostics, and modularize `diagnostics.ts` (977 → 552 lines, 0 SCC cycles) (#6628, #6629, #6632, #6635, #6638, #6639, #6640, #6644, #6654, #6694).

## 0.5.163 (2027-01-02)

### Performance
- **@barocss/cad, @barocss/barocad, @barocss/cad-model**: Add AABB broadphase clearance/connectivity & incremental slice probe cache (#6621 — #6484, #6485, #6544) and zero-alloc clearance (#6486), basisD1/RT cache with instance owner isolation (#6487), and Morton LBVH + Kernel12 (#6531) (#6623).

### Fixed
- **@barocss/barocad, @barocss/cad-model**: Stabilize decompile fixed-point clones/selectors, datum mirrors, and symbolic `let`/`check` declarations (#6616 — #6473, #6488, #6527, #6553, #6560, #6565).
- **@barocss/barocad, @barocss/cad**: Unify B3 edge/face selectors, prompt SSoT parity, and error contracts (#6620 — #6508, #6510).
- **@barocss/barocad**: Support open-sheet round-trip verification, non-self-intersecting figure-8 infinity glyph contours, and hollow-cavity floating checks with post-interference verification (#6617 — #6550, #6525, #6543).
- **@barocss/barocad, @barocss/cad-model**: Support 3D curve paths, `sheet_path_flange corner_r`, spline `plane_along_path`, and closed sweep guides (#6608 — #6545, #6539, #6561, #6491).
- **@barocss/cad, @barocss/cad-sheet, @barocss/cad-frames, @barocss/barocad**: Resolve 14 B6 sheet-metal, shell, fillet, and single-op P1 bugs (#6609 — #6462, #6471, #6475, #6481, #6490, #6494, #6498, #6503, #6506, #6507, #6538, #6548, #6552, #6563).
- **@barocss/barocad**: Unify placed hardware ref resolution and import topology/material preservation (#6615 — #6483, #6502, #6562, #6569).
- **@barocss/barocad**: Resolve B4 scope, import, variant, `with`, and placement issues (#6618 — #6474, #6477, #6489, #6500, #6504, #6505, #6512, #6523, #6524, #6541).

## 0.5.162 (2027-01-01)

### Added
- **@barocss/cad-cli**: Add two-pass Reverse-CAD `fitParametersToPicture` and `createFittedPhotoReconstructor` parametric dimension optimizer with Pass 1 silhouette IoU gate and Pass 2 1px RGB/chroma edge refinement (#6566).

### Fixed
- **@barocss/barocad, @barocss/cad-model**: Preserve culled gear metadata in cutaway views and retain frame member metadata across multi-part boolean cuts (#6497, #6479, #6582).
- **@barocss/cad-model**: Populate `DisplayFace.originFeatureId` from owning B-Rep face feature IDs on merged boolean faces with structural separator validation (#6461, #6472).
- **@barocss/barocad**: Normalize decompiled `variant` `suppress`/`override` targets against flattened output so active-variant round-trips recompile cleanly (#6460, #6463).
- **@barocss/barocad**: Group connected belts and wheels (including shared-wheel belt unions and decal chains) as rigid drives during `explode` (#6456, #6459).
- **@barocss/barocad**: Suppress fully culled belt wheel nodes during cutaway evaluation to prevent missing `doc.bodies` metadata (#6457, #6458).

### Changed
- **@barocss/barocad, ci**: Enable esbuild code splitting and expand `test-barocad` to 4 LPT-balanced shards (#6482).
- **agents**: Add `verify-barocad` skill and lightweight verification playbooks (#6568).

## 0.5.161 (2027-01-01)

### Fixed
- **@barocss/barocad**: Exclude merged/crest bead faces when resolving sheet `face=top` (#6444, #6447).
- **@barocss/barocad**: Unify `analyzeBarocadAssemblyClearance.floatingCount` / `maxAirGapMm` with `check floating_parts` oracle and share decal/intra-frame rules (#6445, #6451).
- **@barocss/cad**: Emit explicit `[SHELL_GENERAL_FACE_UNSUPPORTED]` refusal code and workaround guidance for variable fillet + multi-thickness shell (#6446, #6452).
- **@barocss/barocad**: Persist and re-emit top-level `variant` blocks on decompile with deduplicated multi-target `suppress` and prototype-name guards (#6443, #6453).

### Changed
- **@barocss/cad-model, @barocss/barocad**: Add structured B-Rep face refs (`brepFaceIndices`, `brepFaceNames`, `isMergedDisplayFace`) and semantic metadata (`originFeatureId`, `semanticRole`, `isSynthetic`) to `DisplayFace` with full `sliceMeshRemap` support (#6448 Phase 1 & 2, #6449, #6450).

## 0.5.160 — 2027-01-01

### Added
- **cad-cae**: add L-stable 2nd-order implicit **TR-BDF2** (`implicit-trbdf2`) and `auto` stiff-regime integrator to `simulateMbdSpringFriction` with analytic 2×2 Jacobian Newton solve, adaptive substep halving, and `integratorUsed`/`substepHalvings` telemetry (#6441)

## 0.5.159 — 2027-01-01

### Added
- **barocad**: wire `sweep guide=<sketchId>` to exact closed cubic guide sweep and lossless NURBS decompile (#6388, #6432)

### Fixed
- **shell**: remap `shell-walls` v1/v2 references on `n10+` node IDs and preserve indexed fillet face names (#6428, #6429, #6430)
- **cad**: revert #6426 `boolean-intersections.ts` `along` change that regressed #5906 chamfer (#6431)

## 0.5.158 — 2027-01-01

### Fixed
- **cad**: split flat/curved Catmull-Clark SubD blocks into separate patches (with `NaN`/`Infinity` guards) and deduplicate Boolean `along` cuts per target face with forward/reverse interior-point checks (Part of #6400, #6426)

### Refactored
- **gpu**: establish `viewer/` 4-layer barrels (`core/`, `materials/`, `photoreal/`, `extras/`), `layers.ts` SSoT classifier, and boundary ratchet test; decouple `REFRACT_PARAMS_BYTES` and reclassify raster-only `shaders/product-studio.ts` to `core` reaching **0** upward edges across all 74 `viewer/` files (Part of #6413, #6423, #6424, #6425)

## 0.5.157 — 2026-12-31

### Added
- **barocad**: conditional edge/face Selector DSL (`edges=where(...)` on `fillet`/`chamfer`/`let`, `face=max|min(x|y|z)` & `face=where(...)` on `paint_face`) (#6380, #6419)
- **barocad**: multi-constraint `place` solver (`on` + `coaxial` + `align`/`align_offset` + `tangent`, per-axis over-constraint residual diagnostics) (#6382, #6418)
- **barocad**: multi-thickness `shell` (`floor_t`, `ceiling_t`, `face_thickness={...}`) reusing `shell-walls` v2 & `perFaceShell` with closed-form volume parity and lossless decompile (#6387, #6420)
- **barocad**: variable-radius `fillet r1=<e> r2=<e>` wired natively to kernel `radii` stations with lossless decompile (#6388, #6421)
- **barocad**: `variant` `suppress` & `override material=` with dangling-mate diagnostics and zero-ref template pruning (#6383, #6416)
- **barocad**: `with <targetId>:` context block preprocessor (#6381, #6415)
- **barocad**: `gear anchor=base|center|top`, `mirror across <datum>`, `extrude draft=` / `rib draft=`, `hole thread="M<n>"` ISO tap-drill & multi-coord `at=`, `explode radial=true`, `loft start_continuity=/end_continuity=`, and `thread`/`face_thread` standard `spec="..."` lookup via `@barocss/cad-model` SSoT (#6370, #6376, #6377, #6378, #6379, #6384, #6385, #6386, #6390, #6391, #6392)
- **barocad**: `chamfer d= d2=` two-distance alias and asymmetric chamfer docs (#6364, #6369)

### Fixed
- **barocad**: persist and re-emit top-level `datum` declarations on `decompileStudioDocToBarocad()` (#6372, #6417)
- **barocad**: preserve planar host face across sequential `emboss`/`engrave` (#6375, #6410)
- **barocad**: materialize GCS loops inline before `offset`, `hole_pattern`, and corner ops (#6398, #6409)
- **barocad**: preserve explode shifts on multi-instance round-trip (#6396, #6407)
- **barocad**: expose top-level sketches read-only inside `part` blocks (#6374, #6404)
- **cad**: select whole-round cylindrical band in `face_thread` after knurl split (#6401, #6414)
- **cad**: analytically thicken C0 line+arc `surface_extrude` sheets (#6389, #6412)
- **cad**: report join coordinate and kink angle on non-tangent `OPEN_SWEEP_RAIL` (#6373, #6408)
- **cad-parts**: preserve shaft metadata across `keyway` (#6399, #6406)

### Docs
- **barocad**: document v0.5.157 DSL features, `gusset` `clip>=leg`, and `sheet_dimple` bottom-left origin in prompt & `promptDomains` (#6397, #6402, #6403, #6405, #6411)

## 0.5.156 (2026-12-31)

- **BaroCAD QA fixes (`#6355`, `#6357`, `#6361`, `#6362`, `#6363`)**:
  - Preserve symbolic assembly `check` expressions (`min_z`, `grounded`, `floating_parts`, `max_air_gap`) on `decompileStudioDocToBarocad` (`#6360`).
  - Treat independent `z=0` grounded subassemblies as non-floating in `check floating_parts` and flag single hovering bodies (`#6359`).
  - Default `explode axis=z` to `z_ground=true` and support explicit `z_ground=false` (`#6365`).
  - Preserve unplaced `part` BOM metadata (`process`, `finish_spec`, `tol`) in `compiled.instances` / `doc.render.materials` and re-emit on decompile (`#6366`).
  - Clear `decalScaleTicks`/`decalText` on `cutaway`-clipped difference nodes (keeping `decalOf`) and exclude decals attached to excluded hosts (`#6367`).
- **CI hygiene (`#6353`)**:
  - Enable `pnpm check:hygiene` ratchet gate in `CAD CI/type-check` (`#6358`).

## 0.5.155 (2026-12-31)

- **BaroCAD `v0.5.154` QA bug fixes (`#6338`–`#6348`)**:
  - Compute `computeAssemblyMinZ` from exact tessellated `mesh.positions` before raw NURBS control-point AABB bounds, fixing `-0.506*r` filleted `box` and `-1.906 mm` rotated cylinder `min_z` / `grounded` checks (`#6351`).
  - Keep surface decals (`decalOf` / `decalTargetNodeIdx` / `barocad:decal:*`) attached to their host parts during `explode` (`#6351`).
  - Skip `node.suppressed` during `decompile` and `transformFolding`, and resolve remapped `barocad:decal:<key>` in `scaleTicksEmitter.ts` so `cutaway` culls and `explode` decals match on round-trip (`#6352`).
  - Exclude non-structural surface decals from volumetric `interference` and `coplanar_overlap` (Z-fighting) warnings in `assemblyClearance.ts` (`#6350`).
  - Document `material` `brush_dir=u|v`, `mapping=triplanar|radial|axis`, and bare `flush` shorthand in the 3-tier prompts (`#6349`).

## 0.5.154 (2026-12-31)

- **BaroCAD QA bug fixes (`#6320`–`#6327`)**:
  - Infer dominant horizontal host cylinder axis for `place coaxial=<host>.axis` without `on` (`#6329`).
  - Accept bare standalone `flush` flag on `place ... on <target>.<face>` and exclude decal helper bodies (`__text_decal_*`, `__scale_ticks_*`) from structural AABB (`#6329`).
  - Cull fully enclosed cutaway bodies (suppressing exclusive non-sketch upstream nodes) and absorb `1e-6 mm` `min_z` float drift (`#6330`).
  - Document all 6 `v0.5.153` DSL features in the 3-tier prompt system (`#6328`).
- **BaroCAD Assembly/DFM & SSoT (`#6309`, `#6303`, `#6300`)**:
  - Add `datum <name> plane=|axis=` shared reference planes & axes and prompt docs (`#6332`, `#6333`).
  - Add `part` manufacturing & BOM metadata (`process`, `finish_spec`, `tol`) and prompt docs (`#6334`, `#6335`).
  - Add `material` `brush_dir=u|v` and `mapping=radial|triplanar|axis` end-to-end into `@barocss/gpu` WGSL via bit-packed `object.finish.x` (`#6336`).
  - Expand `CommandSpec` SSoT registry from `12` → `38` commands (+26), wire `assertCommandSpecKeys`, document remaining `#6300` `kv.*` flags, and update stale `designCraftPrompt.ts:5` budget comment (`#6331`, `#6335`).

# Changelog

All notable changes to the `@barocss/*` CAD SDK family and workspace are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) as detailed in [`VERSIONING.md`](VERSIONING.md).

## [0.5.153] - 2026-12-31

### Added (`@barocss/barocad`)
- **3-Tier Modular Prompt & `CommandSpec` SSoT (#6298, #6305, #6310, closes #6299, part of #6300, #6303)**: Lifted brittle hard prompt char ceilings, split prompt docs into `BAROCAD_CORE_PROMPT` + 5 `BAROCAD_DOMAIN_PACKS` + 5 verified runnable `BAROCAD_DOMAIN_EXAMPLES` via `buildBarocadPrompt({ domains })`, expanded the Shape Selection Matrix & coordinate/normal/material pitfalls, documented `hole [cs_d=<e> [cs_angle=90]]`, added 28 high-value `kv.*` parity checks, and introduced `BAROCAD_COMMAND_SPECS` wired live across 12 core commands.
- **Relative Placement Seating & Coaxial Alignment (#6308, #6318, closes #6313)**: Added `place <tpl> [as <alias>] on <target>.<face> [gap=<mm>] [flush=true]` (world-BBox 6-face contact seating with rotation awareness) and `place coaxial=<host>.<bore|axis>` (exact cylindrical axis alignment with split-half deduplication).
- **Assembly-Wide Solid `cutaway` & `explode` (#6311, #6315, closes #6307, part of #6309)**: Added top-level `cutaway plane=|quadrant= [exclude=[...]]` for watertight B-Rep cutaway solids and top-level `explode grid=true z_ground=true gap=... | axis=<x|y|z> factor=<n> from=<id>` for automated knolling and axial exploded views.
- **`boss style=corner`, `variant <name>:`, and `check` Assembly Queries (#6312, #6314, #6316, #6317)**: Added wall-integrated corner bosses (`relErr = 1.7e-14`), single-file `variant <name>:` multi-config `param` overrides (`compileBarocad(src, { variant })`), `min_wall(...)` docs, and `check` queries for `floating_parts`, `max_air_gap`, `grounded`, and `min_z`.

### Fixed (`@barocss/barocad`, `@barocss/cad-model`)
- **Closed `path` in `revolve` & Accurate Open-Path Diagnostics (#6302, closes #6292)**: Accepted coincident-endpoint `path [[...]]` (`gap <= 1e-6 mm`) in `revolve` and replaced the impossible `add "close"` hint on open `path` sketches with `polygon [[...]]` guidance.
- **Collinear Straight `DisplayEdge` 1D Interval Connectivity (#6304, closes #6297)**: Prevented disjoint hole-split straight edge pieces from fusing across air gaps (`rot=[0,0,{0..45}]` round-trip topology exact match `46 === 46`).
- **Plane Basis Docs, Preset Implied-Finish SSoT & Catch Rationale (#6306, part of #6301)**: Documented and verified right-handedness across all 9 `planeFor`/`axisPlane`/`revolvePlaneForAxis` bases, exported `BAROCAD_MATERIAL_PRESET_FINISHES` + `getMaterialPresetImpliedFinish()`, and documented 5 intentional fallback `catch` blocks.
## [0.5.152] - 2026-12-31

### Fixed (`@barocss/cad`, `@barocss/barocad`)
- **Hollow Axis-Touching `revolve` Multi-Shell Partitioning (#6294, closes #6290)**: Partitioned disconnected full-`360°` revolved wall chains into outer (`s`) + cavity (`hole*`) shells ranked by signed Pappus volume, passing strict Euler–Poincaré validation and STEP `BREP_WITH_VOIDS` round-trip.
- **Exact Analytical Normals on Revolved Circular Conical Bevels (#6295, closes #6289)**: Added `isCircularRuledCone()` in `brep-tessellate.ts` to emit exact `Su × Sv` normals across degree-2 rational ruled cones, eliminating the `y = 0` meridian shading seam (`maxSplit: 0.10745 -> 0.00000`, `|ΔLuma|: 11.96 -> 1.23`).
- **Exact Partial-Arc Bounds & Bore Clearance for Planar `scale_ticks at=[u,v]` (#6288, closes #6283)**: Replaced 360° full-circle clamping on partial arcs (`start`/`span`) with exact closed-form trig extrema, quadratic disk roots, inner-tick radius bounds, and annular-sector bore clearance.
- **`place` Trailing `as <alias>` & Syntax/Boolean/Topology Diagnostics (#6287, #6293, closes #6284, #6285, #6291)**: Supported trailing `as <alias>` on `place` statements, prevented syntax errors (`Invalid identifier`) and malformed booleans from misclassifying as `geometry_refused (reduce_50)` or numeric `invalid_params`, and classified `revolve` axis-contact / `Euler–Poincaré` / disconnected-shell topology errors as `geometry_refused` with actionable remediation hints.
## [0.5.151] - 2026-12-31

### Added (`@barocss/barocad`, `@barocss/cad-cli`)
- **Cross-Part In-Context `project` & Coordinate-Rich Sketch Loop Diagnostics (#6281)**: Extended `project <part>.<face|bore|edge|axis>` across translated, 3D-rotated, mirrored, and patterned sibling placements with lossless fixed-point round-trip, surfaced self-intersection crossing `(u,v)`/zero-area/unclosed-endpoint diagnostics, and synced `BAROCAD_SYSTEM_PROMPT` (`30,071 / 30,400` chars).
- **`kernelLimits` Registry Sync (#6279)**: Updated `query_limits` to 26 verified entries covering `v0.5.149`–`v0.5.150` GPU, kernel, robotics, CAM, and metrology capabilities.

### Fixed (`@barocss/cad`, `@barocss/cad-cli`)
- **Stacked Multi-Part `measureJoints` `auto-adjacent` Gate (#6279, closes #6278)**: Separated contact-graph connectivity from pairwise non-adjacent stacked pairs so 3-tier stacked assemblies (`floatingPartCount = 0`) pass `gateG1` without false `air_gap_exceeded`.
- **Kernel Robustness & Known Failure Zeroing (#6280, part of #4942)**: Fixed `nsided-fill-patch` rational circular-arc rim gap (`#3683-2`, multiplicative Coons `1.123e-14 mm` up to `178 deg`), added bounded multi-axis SE(3) near-coplanar boolean snap eliminating dual-ended micro-skins with `0.000 mm` distant shaft drift, and preserved `RADIUS_EXCEEDS_FACE` / added unscaled micro/macro `allowPartialSkip` diagnostics in `rollover-fillet`.

### Performance (`@barocss/cad-react`, `@barocss/cad`, `@barocss/cad-projection`)
- **SDK Bundle Headroom Reclamation (#6282)**: Reclaimed `-23.0 KB` gzip on `@barocss/cad-react/sdk#export` (`259.9 -> 236.9 KB`), `-58.8 KB` on `sdk#worker-app` (`479.3 -> 420.5 KB`), and `-14.3 KB` on `@barocss/cad/api#primitives` (`143.5 -> 129.2 KB`) with zero public API drift.

## [0.5.150] - 2026-12-30

### Fixed (`@barocss/cad`, `@barocss/barocad`, `@barocss/cad-projection`)
- **Shelled Tapered `corner_r` Lofts (#6272, closes #6267)**: Added convex/smooth adjacent-face guard to the NURBS `Patch` branch of `thinCheck()` and replaced tangential corner-arc pinching in `prismOn()` with cross-boundary iso-ruling continuation so `loft(corner_r)` + `shell` succeeds without false `[WALL_TOO_THIN]` / `[OFFSET_FOLDS]`.
- **CPU Studio Section Cap & Outline on Tilted Revolve Pockets (#6271, closes #6268)**: Replaced non-transitive greedy 2D section welding with order-independent 9-neighbor Union-Find spatial welding + tight-first tolerance progression and wired `--section-outline` / `section ... outline` into `studio-preview.ts`.
- **Consistent Floating-Point Epsilon on `check >=/<=` (#6270, closes #6269)**: Unified `diff = lhs - rhs` relative tolerance (`1e-9`) across all 6 comparison operators in `expr.ts`, `geometryScopeEmitter.ts`, and `assemblyClearanceQueries.ts`.
- **`sweep smooth=true` on Continuous Open Straight `move+line` Chains (#6275, closes #6273)**: Allowed `sweep smooth=true` on all-line open `move+line` chains while preserving refusals on mixed curve chains (`arc`/`bezier`) and discontinuous jumps.
- **Shell & Blend Test Invariants (#6276, part of #4942)**: Updated and strengthened `#5488`, `#5486`, and `#5878` shell/blend test assertions.

### Changed (SDK Workspace)
- **SDK Legacy Code Hygiene Ratchet Completed (#6274, closes #3545)**: Hoisted remaining nested helpers in `chat/script.ts` (`26 -> 0`) and tightened `SDK_HYGIENE_CEILINGS` (`dupFn=290/295 < 300`, `nestedDecl=31/35 < 50`) so `pnpm check:hygiene` passes cleanly.

## [0.5.149] - 2026-12-30

### Added (`@barocss/gpu`, `@barocss/cad-cli`, `@barocss/cad-cae`, `@barocss/barocad`, `@barocss/cad-model`, `@barocss/physics`)
- **Dual Studio Glass/Metal Environment & 3D Cathedral `wood_grain` (#6264)**: Separated clean glass transmission backdrop lobe from opaque metal negative-fill reflections under `studio-warm` (`var<storage,> = 8 <= 8`) and upgraded `wood_grain` to 3D concentric growth-ring cathedral albedo veins + open-pore roughness across RT and PT.
- **Reverse-CAD Metrology, 1px Edge Overlay, Floating-Part Gate & Knolling Catalog (#6263)**: Added inner+outer `1px` RGB & `R-B` chroma edge overlays + RT/PT speckle ratio, `measure_joints` floating-part `air_gap > 0.25 mm` FAIL gate, automatic single-part Knolling catalog, and 4 Single-View Metrology utilities.
- **BaroCAD Robotics, Sim2Real USD/Multi-Convex & Stop-for-Review (#6260, #6261, part of #4419, #3459, #4928)**: Lowered articulated `.barocad` `mate` statements to `doc.robot`, added deterministic `multi_convex` collision decomposition across URDF/MJCF/USD/SDF, wired `export_usd` + direct `.barocad` input + 2-stage Stop-for-Review `annotate_review` into `cad-cli`.
- **End-to-End CAM Pipeline & Watertight B-Rep STEP Soft-Jaw Solids (#6259, part of #4712, #3463, #3464)**: Wired `cam_plan`, `cam_soft_jaw` (exact B-Rep STEP AP242), `cam_simulate_stock`, `cam_backplot`, and `cam_emit_gcode` (enforcing `gcode-release-gate`) into `cad-cli` MCP/CLI.
- **Implicit Stiff MBD Integrator (#6258, part of #4419)**: Added A-stable/L-stable 2nd-order implicit TR-BDF2 integrator to `@barocss/physics` `mbd-solver.ts` for ultra-stiff Hertzian cam-followers.

### Fixed (`@barocss/cad`, `@barocss/barocad`, `@barocss/cad-model`, `@barocss/cad-cli`)
- **6.0x Multi-Part Curved Assembly Round-Trip Speedup (#6253, closes #6248)**: Eliminated redundant multi-part B-Rep re-evaluation, `O(N^2)` decompiler prefix slices, and duplicate curved clearance CSG (`15.05s -> 3.07s`, curved clearance `9.7x` faster).
- **Anisotropic Flat-Strap `sweep` `corner_r`, G1 Rounded-Loop Guard & Order-Independent `DisplayEdge` Chaining (#6265)**: Replaced isotropic circumradius check with RMF bend-plane directional extent, tightened G1 tangency guard (`|cross| <= 1e-8`), and fixed out-of-order `DisplayEdge` chain merging.
- **Kernel & CLI Precision Fixes (#6243, #6244, #6246, #6255, #6257)**: Analytical `measureJoints` SSOT (#6233), IEEE-754 1-ULP Z-gap welding (#6237), tapered rounded-rect loft bottom fillet convergence & `loft->fillet->shell` speedup (#6231, #6232), 3 pre-existing rollover-fillet/linked-relink test fixes (#4942), and off-center planar `scale_ticks` bore clearance.

### Changed (`@barocss/cad`, SDK Workspace)
- **Root Barrel Subpath Split & Monolith Modularization (#6245, #6247, #6249-#6251, closes #3543, #3544)**: Split `@barocss/cad` root barrel into 5 domain subpaths and modularized all 12 monolithic v0.5.0 files into `<450L` submodules with zero API drift.
- **SDK Legacy Hygiene Burn-Down (#6252, #6254, #6256, #6262, part of #3545)**: Reduced exact duplicate functions (`706 -> 282`) and nested declarations (`189 -> 50`) while keeping `@barocss/cad-react/sdk#export` at `259.9 / 260.0 KB`.

## [0.5.148] - 2026-12-30

### Added (`@barocss/cad`, `@barocss/cad-interop`, `@barocss/barocad`, `@barocss/cad-cli`)
- **Rolling-Ball NURBS `loft -> fillet -> shell` Chaining & Track 3 Curved STEP Corpus (#6239, closes #4942)**: Enabled rolling-ball NURBS `loft -> fillet -> shell` chaining for `t < r` (STEP round-trip `<= 1.54e-16`, fail-closed `[OFFSET_FOLDS]` refusal when `t >= r`) and expanded the Track 3 curved NURBS STEP golden corpus.
- **Planar `scale_ticks at=[u,v]` Dial Offsets (#6234)**: Added 2D face-local `at=[u,v]` offset placement on `scale_ticks face=planar` dials across all 6 faces, dual dials, and rotated bodies with lossless decompile round-trip.
- **`kernelLimits` MCP Registry Sync (#6240)**: Updated `query_limits` capability entries to reflect `#6234`, `#6238`, and `#6239` support status.

### Changed (`@barocss/cad`, `@barocss/cad-cli`)
- **Modularized CLI MCP & Schema Modules (#6227)**: Split monolithic `mcp.ts` (`6,304 -> 492` lines) and `schemas.ts` (`4,445 -> 27` lines) into 18 cohesive domain modules with bit-identical JSON schemas and zero import cycles.
- **Bundle Headroom Reclamation on `@barocss/cad/api#part` (#6236)**: Reclaimed `-40.8 KB` gzip headroom (`1384.8 -> 1344.0 KB`) via leaf imports and `cylindricalWrapFeature` proof harness decoupling.

### Fixed (`@barocss/cad`, `@barocss/barocad`, `@barocss/gpu`, `@barocss/physics`)
- **Piecewise Knot-Span Strip Quadrature (#6241, closes #1202)**: Split curved boundary strip quadrature at interior edge curve knots in `brep-mass-quadrature.ts`, delivering `167x–727,000x` volume accuracy improvements on oblique SubD splits and nested ellipse lofts.
- **Tilted-Front Glass PT Milky Veil & RT Nested Double-Transmission Liquid (#6238)**: Eliminated tilted-front planar display glass PT milky veil (`|RT-PT| 61.4 -> 2.4`) via grazing-released anti-glare soft-knee compression and restored RT nested double-transmission liquid saturation and meniscus parity (`computeTransmissiveNestRoles`, Beer-Lambert `0.002` floor, analytic ellipsoid chord length).
- **Physics Engineering Solvers Hardening (#6235)**: Hardened `@barocss/physics/engineering` across `stability` (collinear slivers), `clearance` (eccentric arms & thin-wall tunneling), `drop-settle` (far-origin & elastic rebound), `mbd-solver` (RK4 stability/Jordan guard), and `multi-dof-contact` (tangential Jacobian sign & rigid-stop energy accounting).
- **Mixed-Point Closed-Spline Loft Fillet Performance (#6230, closes #6221)**: Eliminated 4,096-station fillet stalls on mixed-point closed-spline lofts via guarded `C^infinity` Hermite interior stations.
- **Coaxial & Parallel Cylindrical Bore Clearance Accuracy (#6229, closes #6222)**: Eliminated 64% chordal sagitta under-reporting on coaxial/parallel cylindrical bore clearance (`0.0539 -> 0.1500 mm`) while preserving 128-sided D-bore accuracy.
- **BaroCAD `boss face=floor` & 3D `rib` Round-Trip Preservation (#6228, closes #6223)**: Preserved `boss face=floor` and oriented 3D `rib` features on BaroCAD decompile round-trip (`volRelErr = 0`).

## [0.5.147] - 2026-12-30

### Added (`@barocss/cad-cli`, `@barocss/barocad`, `@barocss/gpu`)
- **Evidence-Based 3D Verification MCP/CLI Gates (#6224, closes #6220)**: Added `inspect_part`, `measure_joints`, `compare_crops`, and `query_limits` MCP/CLI verification tools with structured Gate `G0–G3` verdicts.
- **BaroCAD Prompt COTS & Mirror Guidance (#6216, closes #6215)**: Documented `#6135` COTS macros (`tube`, `annulus`, `clamp_ring`, `panel_socket`) and the `place ... mirror=` pre-mirror seed reflection rule in `BAROCAD_SYSTEM_PROMPT`, and upgraded decompiled rotation angles to 9-decimal compound Euler round-trip precision.

### Fixed (`@barocss/cad`, `@barocss/barocad`, `@barocss/gpu`)
- **Smooth NURBS Shell on Spline Lofts & Continuous Domes (#6225, closes #6210)**: Preserved smooth NURBS B-Rep topology (`family: 'curved'/'shell'`) when shelling mixed-count closed-spline `loft smooth=true` and `face_dome continuous=true` bodies.
- **Analytic Arc Sweep Path Decompilation (#6219, closes #6213)**: Preserved open circular arc `sweep` paths during `decompileStudioDocToBarocad` as exact analytic `move + arc` chains without `corner_r` polyline degradation.
- **WebGPU RT `leather_grain` & `wire_mesh` Transparency (#6218, closes #6214)**: Added Toksvig specular anti-aliasing for `leather_grain` and `wire_mesh open_area=` open-back aperture transparency (including per-face `paint_face` materials).
- **Explicit 2D/3D Profile Offset Preservation in `sweep` (#6217, closes #6212)**: Preserved explicit 2D/3D profile sketch offsets in `sweep`, achieving `0.000 mm³` interference and exact assembly clearance.

## [0.5.146] - 2026-12-30

### Added (`@barocss/cad`, `@barocss/cad-model`, `@barocss/barocad`, `@barocss/gpu`, `@barocss/cad-cli`, `@barocss/cad-cae`, `@barocss/physics`)
- **B-Rep Kernel Geometry, Surface Blending & Clearance**: Added Class-A G¹ `face_dome` across rounded-rectangle and closed-spline loft caps, C¹ mixed-spline `loft` and non-parallel construction-plane lofts, coaxial clearance & multi-bezier extrude `fillet` accuracy/performance upgrades, off-seam cylinder projection splitting, SubD `split_face`, wide-angle `cylindrical_wrap` crossing `u = 0.5`, 360° revolved `draft`, thin-crown `face_knurl` auto-scaling, and fast torus-cylinder junction filleting.
- **BaroCAD DSL, COTS & Typography**: Enabled open `spline`/`bezier` profiles across `sweep`, `surface_revolve`, `surface_sweep`, `rail_revolve`, and curve patterns, added `pivot=sketch`, 5 new COTS component families + `edge_bevel`, and upgraded curved geometric sans-serif glyphs.
- **WebGPU PBR Materials & Rendering (`@barocss/gpu`)**: Added procedural `carbon_weave`, `walnut_oiled`, anti-reflective coated optical lens, leather grain, and turned-brass PBR finishes with path-trace/realtime parity.
- **Structured MCP, CLI & Agent Governance (`@barocss/cad-cli`, `@barocss/cad-model`)**: Unified the full structured MCP catalog (94+ structured tools & 15 live robot tools including rigid-body `robot_ik` and SHA-256 URDF/MJCF mesh bundles), added `run_script` with read-only geometry queries, work transaction `proposal_*` / `checkpoint_*` lifecycle, `GeometryEffectContract` atomic rollback, strict autonomy tier risk registry, and CLI `spec`, `eval --json`, and warm session daemon support.
- **Robotics, Multi-Robot Cooperation & Benchmarks**: Added parallel mechanisms (Stewart/Delta/5-bar), continuum arms, time-optimal trajectory & cell library modules, multi-robot cooperative task sequence declaration/grasp tracking/verification (`robot_sequence_declare`/`verify`), plus functional assembly and photo-to-parametric benchmarks.
- **CAE & Physics (`@barocss/cad-cae`, `@barocss/physics`)**: Added solver cost/accuracy benchmarks, 5-axis multi-axis machining toolpaths, XPBD cloth generalization, and octree spatial acceleration.

## [0.5.145] - 2026-12-28

### Added (`@barocss/gpu`, `@barocss/barocad`)
- **Symmetric `-Y` Butterfly HDR Contrast, Realtime `emissiveColor` Parity & `emissive_strength` (#5815)**: Added symmetric `-Y` butterfly HDR contrast, realtime `emissiveColor` parity with path-tracing, and per-material `emissive_strength`.
- **Path-Trace HDR Emissive Radiance & Procedural 3D `wood_grain` Finish (#5814)**: Added path-trace HDR `emissive` radiance and procedural 3D `wood_grain` material finish.

## [0.5.144] - 2026-12-28

### Added (`@barocss/gpu`, `@barocss/barocad`)
- **Darker `wire_mesh` Cavities & `scale_ticks labels=deg` (#5812)**: Darkened `wire_mesh` recessed cavities and added `scale_ticks labels=deg` degree-label engraving support.
- **Diamond-Turned Anisotropy & `+Y` Butterfly Contrast (#5811)**: Sharpened diamond-turned anisotropy and `+Y` butterfly contrast in the path-tracer.
- **Softer `studio-warm` HDR Strips & Curved-Glass Denoising (#5808)**: Softened `studio-warm` HDR strip lights with warm `+Y/+X` fill and smoother curved-glass denoising.
- **Linear HDR Studio Lighting & Physical Beer-Lambert Glass/Water (#5806)**: Added true linear HDR studio lighting and physical millimeter Beer-Lambert absorption for glass and water.
- **Rounded `bellows` & Conical/Beveled `scale_ticks` (#5805)**: Added `bellows profile=round` and conical/beveled `scale_ticks` support.
- **Studio-Grade Warm Lighting, Shadow Catcher & Finer Micro-Finishes (#5804)**: Upgraded studio warm lighting, added path-trace shadow catcher, clearer optical glass, and finer procedural micro-finishes.

### Fixed (`@barocss/gpu`)
- **Auto-Centered Turned Finish Origin & Realtime Parity (#5810)**: Auto-centered turned finish origins and balanced `studio-warm` realtime rendering parity with path-tracing.
- **`brushed_metal` Groove Alignment to `finishAxis` (#5809)**: Aligned `brushed_metal` grooves and tangents to `finishAxis` and hardened turned cap shading.

## [0.5.143] - 2026-12-28

### Added (`@barocss/gpu`, `scripts`)
- **Path-Tracer Procedural Finishes & `studio-warm` Softbox (#5802)**: Preserved procedural finishes in the `@barocss/gpu` path-tracer, calibrated brushed/knurl finishes, and added the `studio-warm` softbox lighting preset.
- **Custom Inline `--views` Specs & `--views-json` Camera Rigs (#5799)**: Added custom inline `--views` camera directions and `--views-json` camera rig support in `barocad-gpu-verify`.

### Fixed (`@barocss/barocad`)
- **System Prompt Hardening & Colliding-Pair Interference Diagnostics (#5801)**: Hardened system prompt rules and surfaced colliding body pairs in interference diagnostics.

## [0.5.142] - 2026-12-28

### Added (`@barocss/cad`, `@barocss/barocad`)
- **Cylindrical `scale_ticks` Decal/Engrave Command (#5795, closes #5789)**: Added cylindrical `scale_ticks` command supporting dial/ring tick decals and engraving.
- **Large-Cap & Dual-Cap Conical Frustum Chamfers (#5794, closes #5790)**: Extended conical frustum chamfers to support large-cap and dual-cap chamfering.
- **Same-Facing Coplanar Overlap (Z-Fighting) Detection (#5793, closes #5791)**: Detected same-facing coplanar overlaps and emitted structured diagnostics.

### Fixed (`@barocss/cad`)
- **Multi-Shell / Non-Convex Interference & Large-Assembly Acceleration (#5798, #4942)**: Fixed multi-shell and non-convex interference detection and accelerated large-assembly `checkAssemblyInterference`.
- **Stitched Open Circular Arc Re-Anchoring & Edge-Finish Sync (#5797, #4942)**: Re-anchored stitched open circular arcs and synchronized edge-finish tests.
- **STEP Core Test Fixes (#5796, #4942)**: Resolved 4 pre-existing STEP core test failures.

## [0.5.141] - 2026-12-28

### Added (`@barocss/barocad`)
- **`hollow_fill` Cavity Fluid Helper & Optical-Glass Containment Exemption (#5788, closes #5776)**: Added native `hollow_fill` with Z-frame unwrapping and optical-glass `containedPairs` exemption in `analyzeBarocadAssemblyClearance`.
- **Native Tapered Pleated `bellows` Primitive (#5787, closes #5777)**: Added `bellows` compiling to a single watertight `revolve` solid with SE(3) round-trip detector `tryFormatBellows`.

### Fixed (`@barocss/barocad`, `scripts`)
- **`--motion` Interference Parity & No-Op Param Sweep Detection (#5786, closes #5774)**: Aligned `--motion` frame interference checks with static baseline, reported honest `clearanceSkipped: true`/`null` fields, and added per-param `detectNoOpSweepParams` with `motion_no_op` diagnostic.

## [0.5.140] - 2026-12-28

### Added (`@barocss/barocad`, `scripts`)
- **Modular System Prompt & Diagnostics Fix (#5783, closes #5780, #5775)**: Modularized `BAROCAD_SYSTEM_PROMPT` with a Shape Selection Matrix (`maxLineLen <= 130` chars), inline `flange` X-forward axis and `revolve r >= 0` guidance, and 4 compiler-verified `0.000 mm³` native snippets; fixed `diagnostics.ts` inversions (`Unrecognized statement -> syntax_error`, `bends too tightly` / `revolve crosses axis -> geometry_refused`).

### Fixed (`@barocss/barocad`, `scripts`)
- **Unified 3-Way View Alignment, `--mask` & `--bg` (#5784, closes #5779, #5778)**: Aligned orthogonal `flat`/`studio`/`webgpu` view axes across all 7 views and added pure-geometry binary `--mask` PNG output plus the `--bg light|white|dark` CLI flag.

## [0.5.139] - 2026-12-28

### Added (`@barocss/cad`, `@barocss/barocad`, `@barocss/gpu`, `@barocss/cad-model`, `@barocss/cad-projection`)
- **C-Collar Arc Chamfer Mitres & `arc_collar` DSL (#5773, closes #5768)**: Generalized C-collar arc+plane inside-corner chamfer mitres and added native `.barocad` `arc_collar` DSL support.
- **`wire_mesh` Finish & Panel/Control Glyphs (#5771, closes #5770)**: Added `wire_mesh` (ID 14) woven metallic grill finish and 19 ASCII control and hardware media panel engrave/emboss glyphs.
- **CPU Studio 2-Pass Glass, Procedural Finishes & `--cpu-theme` (#5772, closes #5769)**: Added 2-pass glass transparency, 8 procedural finishes, and `--cpu-theme light|dark` for CPU `--cpu-mode studio`.

### Fixed (`@barocss/cad`)
- **Grazing Cone Cap Seam, STEP Stress Corpus & Bundle Reclaim (#5781, #4942)**: Hardened `179.95°..179.999°` grazing planar-cap seams, added STEP export→import→edit→re-export stress coverage, and trimmed `@barocss/cad/api#part` back to `1333.3 / 1335.0 KB` gzip.

## [0.5.138] - 2026-12-28

### Added (`@barocss/cad-model`, `@barocss/barocad`, `@barocss/gpu`, `scripts`)
- **Optical Glass, GTAO+AgX & `--path-trace` WebGPU CLI (#5762)**: Wired `transmission`, `ior`, and `film` optical glass properties, GTAO+AgX rendering, and the `--path-trace` WebGPU CLI flag.
- **Persistent Edge/Face TNP Survival & `brokenRef` Diagnostics (#5764, #4942)**: Hardened persistent edge/face TNP recovery with `brokenRef` diagnostics and `tnpReviewQueue` structured refusal receipts.

### Fixed (`@barocss/cad`, `@barocss/barocad`)
- **Tiny-Tilt Cylinder/Cone Booleans, Grazing Sphere-Torus SSI & Planar Chord-Sweep (#5765, #4942)**: Added 6-point Gauss-Legendre `loopVectorAreaWith`, grazing sphere-torus SSI retry, equal-cone × equal-cone SE(3) analytic solver, and `dy=1e-5` 128-sample `joinPieces` fix.
- **Multi-Corner, Acute-Notch & Off-Origin Fillet/Chamfer Hardening (#5766, #4942)**: Added staircase coplanar stale edge-name guard, rotated/off-origin L/T/U fillet mitre tolerance, `< 60°` acute notch `keepInWedge`, off-origin `[10000]` horn-torus analytic normal and Hermite Bernstein convex-hull guard, plus `coordScale` `exactCyl`.
- **Warning Diagnostics Classification (#5763, closes #5758)**: Classified warnings with explicit `severity` and warning-specific kinds (`interference_detected`, `geometry_clamped`, `info`).

## [0.5.137] - 2026-12-28

### Added (`@barocss/gpu`, `@barocss/cad-model`, `@barocss/barocad`)
- **`bead_blasted` & `straight_knurl` Finishes, `finish_axis=x|y|z` & Calibrated `leather_grain` (#5760)**: Added `bead_blasted` and `straight_knurl` procedural triplanar finishes, `finish_axis=x|y|z` orientation control, and calibrated micro-pebble `leather_grain`.

### Fixed (`@barocss/barocad`, `@barocss/cad-model`)
- **Mate Anchor Resolution, Ring Fastener Sizing & `kind: 'info'` Diagnostics (#5759)**: Added `mate at=<anchor>` resolution, size-gated `ring`/`collar` fastener heuristics with explicit `mateAxis` preference, and `kind: 'info'` diagnostic classification.

## [0.5.136] - 2026-12-28

### Added (`@barocss/barocad`, `scripts`)
- **Sub-D Primitives & Cage Sculpting Modifiers (#5755)**: Added `subd_*` primitives (`cylinder`, `sphere`, `torus`, `tube`, `cage`) and cage sculpting modifiers.
- **Structured Refusal Diagnostics & Remediation Hints (#5756)**: Added machine-readable refusal diagnostics and remediation hints across `@barocss/barocad` and `barocad-gpu-verify`.
- **Edge Transition Filters (#5754)**: Added `edges=junction|concave|convex` transition filters for fillet and chamfer edge selection.

## [0.5.135] - 2026-12-28

### Added (`@barocss/cad-model`, `@barocss/gpu`, `@barocss/barocad`, `scripts`)
- **Assembly Sequencer v2 — Contact-Graph BFS & 2-Stage Linear Insertion (#5752)**: Upgraded assembly sequencing with contact-graph BFS ordering and two-stage linear insertion trajectories.
- **Named 3D Anchor Points & Cross-Instance Auto-Resolution (#5751)**: Added named 3D anchor points in `@barocss/barocad` with automatic cross-instance resolution.
- **Knolling-to-Assembly WebGPU MP4 CLI (#5749)**: Added `--assemble-video` for rendering knolling-to-assembly videos with WebGPU and optional DoF.
- **`leather_grain` Triplanar Finish & Aperture Bokeh DoF Post-Pass (#5748)**: Added the `leather_grain` procedural triplanar finish and optional aperture bokeh depth-of-field post-pass across `@barocss/gpu`, `@barocss/cad-model`, and `@barocss/barocad`.
- **Pure Knolling Flat-Lay Layout & Inside-Out Assembly Sequence (#5746)**: Added pure knolling flat-lay layout and inside-out assembly sequence planning in `@barocss/cad-model`.

### Fixed (`@barocss/barocad`)
- **Hollow Cylinder Chamfer/Fillet Rims & Chained Separate Pattern `partCount` (#5750, closes #5745, #5740)**: Preserved hollow cylinder chamfer/fillet rims and fixed `partCount` propagation across chained `separate` patterns.

## [0.5.134] - 2026-12-28

### Fixed (`@barocss/cad`, `@barocss/cad-frames`, `@barocss/cad-model`, `@barocss/barocad`)
- **Track A — B-Rep Manifold Hardening (#5744)**: Centered off-origin `frame_base_plate`, `frame_clamp`, `frame_lug`, and `frame_splice` at `x=400`/`-1200`, fixed `part-surface-emboss` parent solid consumption and mitered continuous seam normals on multi-sketch sphere `surface_emboss`/`deboss`, refused coplanar Z-fold normal reversals in `blend_surface`, and hardened `cable_grommet` chamfered solid box manifoldness.
- **Track C — Topological Naming & Ergonomics (#5742)**: Added default face-centroid UV projection for `cable_grommet`, dominant cylinder selection for `face_thread`/`face_knurl` `face=curved` after `chamfer edges=all`, end-to-end `pattern circular separate=true` + `mirror` with deferred transforms, fixed `flex_pipe` `sag` rotation drift (`0.6769mm -> 4.68e-7mm`), and aligned `gear axis=x|y|z` parity.

### Performance (`@barocss/barocad`, `scripts`)
- **Track B — Large-Assembly Clearance Acceleration (#5743)**: Added flat binary BVH, dual-BVH triangle narrowphase, and lazy single-node B-Rep extraction, speeding 114-body actuator clearance `19.2s -> 2.46s` and 351-body FSAE `>120s -> 3.42s`, and raising the auto-skip threshold from `80 -> 400` bodies.

### Refactored (`@barocss/cad`, `@barocss/cad-model`, `scripts`)
- **Track D — Architecture Hygiene & Test Zeroing (#5741, #4942)**: Fixed 4 pre-existing `@barocss/cad-model` tests (`43/43`), modularized `scripts/barocad-gpu-verify.mjs` (`1,125 -> 779` lines), and trimmed 5 `upward-layer` edges (`@barocss/cad 32 -> 29`, `@barocss/cad-model 55 -> 53`) with `runtime-sccs=0` on both.

## [0.5.133] - 2026-12-28

### Added (`@barocss/barocad`)
- **System Prompt & README Wave 6D/6E + 7A–7D Catalog (#5735)**: Updated `BAROCAD_SYSTEM_PROMPT` (`<= 145` lines) and `README.md` with the complete Wave 6D/6E and Wave 7A–7D 67-statement catalog plus regression coverage.

### Fixed (`@barocss/barocad`, `scripts`)
- **1,000+ Body LRU Drop, `kernelErrors` Promotion & Hollow Pipe Waypoint Collapse (#5737, closes #5732, #5726)**: Added a call-local `evaluatedThisCall` `Map` preventing `>512`-component LRU mid-call body drops on 1,000+ body assemblies, promoted `compiled.kernelErrors` in `barocad-gpu-verify` to prevent false-green `ok: true`, and unconditionally collapsed collinear waypoints in hollow `pipe corner_r` fixing the `58 !== 66` round-trip face count mismatch.
- **Mirrored Separate Pattern Metadata & Subassembly `rib` `from[]` Decompile (#5736, closes #5733, #5721)**: Preserved metadata and materials for `pattern ... separate=true`, `curve_body_pattern ... result=separate`, and `mirror` with deferred outer transforms, and restricted `instanceGroupingEmitter` `from` node-index whitelisting to `loft` to fix `subassembly` `rib`/`flex_pipe` `from=[x,y,z]` decompile `SyntaxError`.

## [0.5.132] - 2026-12-28

### Added (`@barocss/barocad`, `@barocss/cad-model`, `@barocss/cad-parts`, `@barocss/cad-sheet`, `@barocss/cad-frames`)
- **Wave 7A — 14 Class-A Surfacing & Direct Shaping Statements (#5728)**: Added `ruled_surface`, `extend_surface`, `replace_face`, `untrim_surface`, `unstitch_surface`, `reverse_surface`, `boundary_fill`, `face_dome`, `face_fillet`, `full_round`, `transform_face`, `thin_extrude`, `rail_revolve`, and `cylindrical_wrap`.
- **Wave 7B — 14 Mechanical, Robotics & Powertrain Hardware Statements (#5729)**: Added `internal_gear`, `ratchet_wheel`, `geneva_wheel`, `pillow_block`, `shaft_collar`, `retaining_ring`, `oring`, `pin`, `eye_bolt`, `wing_nut`, `t_slot_nut`, `handwheel`, `lobed_knob`, and `pipe_flange`, plus `shaft grooves=/holes=`.
- **Wave 7C — 26 Enclosure, Joinery, Sheet Metal, T-Slot & Frame Attachment Statements (#5730)**: Added `cable_grommet`, `connector_body`, `connector_opening`, `panel_cutout`, `keyhole_slot`, `captive_nut_slot`, `tslot`, `dogbone`, `finger_joint`, `tab_and_slot`, `living_hinge`, `crush_rib`, `sheet_jog`, `sheet_dimple`, `sheet_bead`, `sheet_gusset`, `sheet_extruded_hole`, `sheet_knockout`, `sheet_lance_tab`, `sheet_bridge_lance`, `sheet_perforate`, `sheet_lofted_flange`, `sheet_path_flange`, `frame_clamp`, `frame_lug`, and `frame_splice`.
- **Wave 7D — 13 Feature Patterns, Construction Planes & Surface Detail Statements (#5731)**: Added `curve_body_pattern`, `linear_feature_pattern`, `circular_feature_pattern`, `fill_feature_pattern`, `curve_feature_pattern`, `offset_plane`, `plane_along_path`, `plane_at_angle`, `three_point_plane`, and `tangent_plane` (with `sketch ... on <planeId>:`), plus `face_knurl`, `face_thread`, and `surface_emboss`.

## [0.5.131] - 2026-12-28

### Added (`@barocss/barocad`, `@barocss/cad-model`, `@barocss/gpu`, `scripts`)
- **Material Finish Scale & Strength (#5724)**: Added end-to-end `.barocad` `material ... finish_scale=<num> finish_strength=<0..1>` compile/decompile support, `paint_face` `barocad:faceMatDef:*` persistence, `barocad-gpu-verify.mjs` integration, and `@barocss/gpu` `Mesh.material` forwarding.

### Fixed (`@barocss/barocad`, `scripts`)
- **Split/Mirror Round-Trip, Material-Only Transform, Motion Clearance Guard & `face=all` Curve Projection (#5725)**: Sanitized dotted `sideName` on `split keep=positive|negative`, ensured 1:1 `doc.bodies` parity for `mirror` of `split keep=both` halves, preserved appearance across `split keep=both` + material-only `transform` round-trips, added `--skip-clearance` and `>80`-body guard in `barocad-motion-verify.mjs`, and enabled `split_face face=all curve=<path|spline> dir=[...]` S-curve parting-line projection.

## [0.5.130] - 2026-12-28

### Added (`@barocss/barocad`, `@barocss/cad-model`, `@barocss/gpu`)
- **Wave 6E 3D Curve-Network, `split_face` & `paint_face` Grammar (#5720)**: Added 3D curve-network `network_surface u_curves/v_curves`, `split_face` auto-unique parting lines, and zero-gap `paint_face` with `finish=` forwarding.
- **Triplanar Procedural Surface Finishes & Product-PBR Fix (#5719)**: Fixed `@barocss/gpu` Product-PBR white-shading blowout and added triplanar WGSL `carbon_weave`, `brushed_metal`, `cast_grain`, and `knurled` finishes wired to `.barocad` `material ... finish=`.
- **Wave 6D-1 Structural Frame Fasteners & `place` Mirror/Pattern DSL (#5713)**: Added `frame_base_plate`, `frame_corner_bracket`, `weld_bead`, and `place ... mirror=/pattern=` with exact O(3)/SE(3) Klein-4 closure plus multi-member frame LRU and decompiler fixes.
- **Wave 6D-2 Class-A Surfacing DSL (#5712)**: Added `sew`, `offset_surface ... as <id>`, `trim_surface`, `blend_surface`, and `network_surface`, plus fixed C0 interior-knot `evaluateSurfaceD1` handling in `mesh.ts`.

### Fixed (`@barocss/cad`, `@barocss/cad-model`, `@barocss/barocad`, `scripts`)
- **Multi-Part Plastic/Sheet Face Normalization & Nested `n<k>` Remap (#5723, closes #5717)**: Normalized `vent`, `louver`, and `boss` semantic face references across multi-part and `subassembly` bodies and remapped nested `n<k>` refs on decompile.
- **1,000+ Body Assembly Limits & GPU Verifier Telemetry (#5722, closes #5718)**: Raised `MAX_TOTAL_INSTANCES` (`512 -> 4096`), `MAX_TOTAL_DOC_NODES` (`4096 -> 16384`), and `CadPartLimits.features` (`2048 -> 16384`), and added `--json` error wrapping plus `evalMs`/`roundTripMs`/`clearanceMs`.
- **Intra-Frame Clearance Exclusion, `--skip-clearance` & Inline `as <alias>` (#5716)**: Excluded intra-`frame` sibling pairs from clearance reports, added `--skip-clearance`, and allowed inline `as <alias>` anywhere among key-value arguments on surfacing ops.
- **Wildcard Exports, Typed Angles & Keyway-Before-Belt Refs (#5711, closes #5710)**: Resolved wildcard `./*` `exports` in `scripts/barocad-gpu-verify.mjs`, added typed `angle` `deg(...)` expression handling, and preserved `keyway ... as <alias>` references before `belt` during decompilation.

### Refactored (`@barocss/cad-model`)
- **Zero Runtime SCCs (#5714)**: Eliminated both runtime dependency cycles in `@barocss/cad-model` (`runtime-sccs 2 (42 files) -> 0 (0 files)`, `upward-layer 56 -> 55`) and tightened `check-deps-baseline.json`.

## [0.5.129] - 2026-12-28

### Added (`@barocss/barocad`, `@barocss/cad-model`)
- **Wave 6C-1 Linkage & Seal Hardware DSL (#5702)**: Added `clevis_fork`, `rod_end`, `bellcrank`, `turnbuckle`, and `oring_gland` with strict B-Rep output and lossless decompile round-trip.
- **Wave 6C-2 Direct Shaping & G2 Fillet DSL (#5705)**: Added `split`, `offset_face`, `delete_face`, and `fillet continuity=g2 & corner=g2 setback=`, plus extracted `sliceMeshRemap.ts`.

### Fixed (`@barocss/barocad`, `@barocss/cad`)
- **Global SE(3) `T_outer * T_inner` Composition in Decompiler (#5708)**: Composed decompiler SE(3) placements with exact affine math across 5 decompiler emitters.
- **Coplanar `axis=x`/`axis=y` Belt Wheel Auto-Projection (#5707)**: Auto-projected coplanar `axis=x` and `axis=y` pulleys and sprockets into a shared drive plane with an SE(3) non-commutativity (`translate -> rotate`) refusal guard.
- **`surface_sweep` `corner_r` Paths, Open Spline Rails & Slice Cache Keys (#5706, closes #5697)**: Preserved `path ... corner_r=` arc fillets, accepted open `spline closed=false` rails, and fixed `COMPONENT_EVAL_LRU` stale cache invalidation.

### Refactored (`@barocss/cad`, `@barocss/cad-model`)
- **Engine Coupling Hygiene (#5703)**: Eliminated `features -> part` and `domain -> chat/team` upward coupling (`@barocss/cad` upward-layer `33 -> 32`, `@barocss/cad-model` upward-layer `58 -> 56`), tightening `check-deps-baseline.json`.

## [0.5.128] - 2026-12-28

### Added (`@barocss/gpu`, `@barocss/barocad`, `@barocss/cad-model`, `scripts`)
- **Studio Product-Photo PBR Mode in `@barocss/gpu` (#5701)**: Added `renderStyle: 'product'` with 5-panel WGSL softbox IBL, dual-ring crevice/macro AO, `productGroundShadow`, and `--render-style <cad|product>` in `barocad:gpu-verify`.
- **Wave 6B Drive & Spring Hardware DSL in `@barocss/barocad` (#5700)**: Added `sprocket`, `pulley`, `belt`, `coupling`, `keyway`, and `spring` with strict B-Rep output and lossless decompile round-trip.
- **CPU Shading & Studio Preview Modes in `barocad:gpu-verify` (#5698, closes #5695)**: Added `--cpu-mode <flat|shaded|studio>` (default `'flat'`) with `.barocad` material/color rendering via `renderStudioPreviewRgba`, uppercase view-label glyphs, and `--motion --backend cpu --cpu-mode studio` support.

### Fixed (`@barocss/cad`)
- **Exact NURBS Boundary `srcCurve` Preservation in `boolean-geometry.ts` (#5699, closes #5691)**: Preserved exact NURBS boundary `srcCurve` in the iso fast path, fixing `directModelingStress` `TRANSFORM_FACE_UNSUPPORTED` on `top-g1-g2-reblend`.

## [0.5.127] - 2026-12-28

### Added (`@barocss/gpu`, `scripts`)
- **Motion Keyframe Strip & Kinematic Telemetry in `barocad:gpu-verify` (#5686)**: Added `--motion` keyframe strip rendering (`motion-contact-sheet.png`) and kinematic interference telemetry to `pnpm barocad:gpu-verify`.

### Fixed (`@barocss/cad`, `@barocss/barocad`)
- **G1 Multi-Span Open Sweeps & UV Boundary Bisection (#5693, closes #5689)**: Split G1 multi-span open sweeps at `mult >= degree` knots and guarded UV boundary iso-line bisection (`nonManifold=18 -> 0`, `450×` volume accuracy, `4×` lighter mesh on multi-90° hollow `pipe bend_r`).
- **Exact Rational Circle Sections in `surface_sweep + thicken` (#5692, closes #5687)**: Preserved exact rational 2-semicircle sections in `surface_sweep + thicken` (`1,388` mesh faces `3.9s` → `16` exact B-Rep faces `0.4s`).
- **`chamfer`/`fillet` Edge Filters & Unplaced `subassembly` Aliases (#5690, closes #5688)**: Preserved `edges=top` and explicit `edges=[...]` filters across `subDoc` remap and sanitized unplaced `subassembly` dotted aliases.

### Performance (`@barocss/cad`)
- **`@barocss/cad/api#part` Bundle Headroom (#5694)**: Reclaimed `-3.2 KB` gzip headroom (`1331.6 / 1335.0 KB`) via solver, Boehm, and helper deduplication.

## [0.5.126] - 2026-12-27

### Added (`@barocss/barocad`, `@barocss/cad`)
- **Design Craft Prompt & 4-View Visual Critic Rubric (#5684)**: Exported `BAROCAD_DESIGN_CRAFT_PROMPT`, `BAROCAD_VISUAL_CRITIC_RUBRIC`, `buildBarocadVisualCriticPrompt`, and their TypeScript types from `@barocss/barocad` (keeping `BAROCAD_SYSTEM_PROMPT` compact at `145` lines).
- **General Line/Arc Profiles in Section-Law Open RMF Sweep (#5678, closes #5675)**: Extended Wave 6A `sweep twist/scale` to support general line/arc profiles (`rect`, `circle`, L/U polygons, `slot`).

### Fixed (`@barocss/cad`, `@barocss/barocad`)
- **Base-Plate Sheet Edge Priority & Oriented `xy`/`xz`/`yz`/Tilted Sheet Frames (#5681)**: Prioritized base-plate perimeter edges over bent flange `.tip` rims (fixing 4-flange `edge=right`), demoted internal cut/trim seams below `.tip`, and derived `(uAxis, vAxis)` from the plate's perpendicular side/90°-leg face normals across `xy`, `xz`, `yz`, tilted, and yawed sheet frames.
- **Valid Sheet Corner Selection for `corner_relief` After `flange corner=miter` (#5677, closes #5672)**: Ranked valid sheet corner edges with kernel probe verification, locked semantic corners to the target quadrant/cluster, preserved `[NOT_A_SHEET]` probe errors, and shared the ranking rules with the decompiler.
- **Exact Analytic Cone `offsetSurface` & Coaxial `surface_revolve + thicken` (#5679, closes #5652)**: Eliminated `surface_revolve + thicken` face explosion (`3,072 -> 12` faces).
- **SubD Shell Hang & Placed Multi-Member `frame` Clearance Scoping (#5670)**: Fixed `#5305 (1)` `subd.test.mjs` `>120s` shell hang and scoped clearance analysis for placed multi-member frames.
- **Modifier Chain Names, `repeat` Instances, `let`/`fn` Checks, `bearing step`, and Sheet Edges (#5667, closes #5663, #5656, #5655, #5654, #5646)**: Preserved modifier names for `clearance()`, `subassembly`+`repeat` `res.instances`, `let`/`fn` mixed-`check`, 1-indexed `bearing step` prompt/diagnostics, and `hem`/`corner_relief` semantic keys.
- **Preserved `res.instances` for `subassembly` `frame + gusset + end_cap` Round-Trip (#5676, closes #5673)** and **Ruled `smooth=false` on Multi-Station `loft` Decompile (#5674)**.

### Performance (`@barocss/cad`)
- **`@barocss/cad/api#part` Bundle Headroom (#5682, #5683)**: Reclaimed `~5.0 KB` gzip headroom under the `1335.0 KB` budget via behavior-preserving structural deduplication (NURBS loop & helper sharing).

## [0.5.125] - 2026-12-27

### Added (`@barocss/cad-model`, `@barocss/cad-sheet`, `@barocss/barocad`, `@barocss/gpu`)
- **Standalone Headless `@barocss/gpu` 4-View PBR Verifier (#5657)**: Added `pnpm barocad:gpu-verify` (`scripts/barocad-gpu-verify.mjs`) compiling/verifying `.barocad` models, rendering 4-view Metal WebGPU PBR PNGs + 2×2 `contact-sheet.png` with automatic `@barocss/cad-agent/views` CPU fallback, blank-frame guards, and structured `report.json`.
- **Deterministic Multi-Plate 3D Print Auto-Layout & Multi-Plate 3MF Manifest Export (#5661, closes #4948)**: Added deterministic multi-plate packing and manifest export in `@barocss/cad-model`.
- **`corner_relief obround/tear`, Symmetric 3D `flange miter`, and `louver` `flatPattern` Unfold (#5662, closes #5620)**: Completed sheet-metal corner reliefs, symmetric 3D flange miters, and louver flat-pattern unfolding.
- **Wave 6A Sculpting — Guided `loft`, Twisted/Tapered `sweep`, and `surface_sweep` (#5664)**: Added `guide=`/`guides=` on `loft` with exact `nurbs(...)` round-trip, twisted/tapered `sweep`, and open-sheet `surface_sweep`.
- **Automatic 3D Mandrel-Bend Corner Filleting (`bend_r`) for `pipe` Paths (#5649)**: Added automatic 3D bend-radius filleting with collinear waypoint collapse before setback clamping.

### Fixed (`@barocss/cad`, `@barocss/barocad`)
- **`shell -> draft` Planar Frustum Boolean Fix (#5669, closes #5647)**: Replaced fragile sequential overlapping `draftWedge` subtractions on open-top/through-open planar-walled shelled enclosures with exact closed-form `outer - inner_i` frustum subtraction (`draftOpenShelledPrism`), eliminating `NOT_PLANAR_WITHIN_FLOAT` crashes, `-50..-73 mm³` floor undercut errors, and face fragmentation while preserving exact `#5396` draft semantics for downstream `rib`/`boss` Booleans.
- **Branched `as <id>` Modifiers & Repeated `frame`/`end_cap`/`gusset` Transform Baking (#5666, closes #5648, #5653)**: Fixed decompilation of branched `as <id>` plastic/sheet-metal modifiers and baked transforms across repeated structural frames, end caps, and gussets.
- **Open-Surface Verifier & `boss`/`louver`/`vent` Input Validation (#5645, closes #5639, #5643, #5644)**: Hardened `verifyBarocadScript` for open surfaces and validated plastic/sheet feature inputs.
- **`flex_pipe` Chord Tangents, `louver`/`boss`/`corner_relief`/`emboss` Guards, and `bend_r` Clamp Warning (#5668, closes #5660, #5659, #5651, #5650, #5658, #5665)**: Fixed chord tangent handling, feature safety guards, and bend-radius clamp warnings.

## [0.5.124] - 2026-12-27

### Added (`@barocss/cad`, `@barocss/cad-model`, `@barocss/barocad`)
- **Diagonal/Side-Wall `rib` & `vent pattern=grid` (#5638, closes #5617)**: Extended plastic `rib` support to diagonal and side-wall ribs and added `vent pattern=grid` cutouts.
- **`SubdNode.steps=3` & Smooth `rect->circle->rect` `surface_loft` Outward `thicken` (#5641, closes #5628)**: Expanded Catmull-Clark SubD subdivision limit to `steps=3` and enabled outward `thicken` on smooth `rect->circle->rect` surface lofts.

### Fixed (`@barocss/barocad`)
- **`frame` Material, Prompt Parity, `maxDistanceMm` AABB Cutoff, and Non-Finite Clearance (#5640, closes #5636)**: Resolved `frame` material propagation, updated prompt parity, added AABB distance cutoff (`maxDistanceMm`) to `analyzeBarocadAssemblyClearance`, and guarded non-finite `minDist`.

## [0.5.123] - 2026-12-27

### Added (`@barocss/barocad`, `@barocss/cad-model`, `@barocss/cad-parts`)
- **Assembly Clearance & Interference Checks (#5634)**: Added `clearance()` and `interference()` check queries plus `analyzeBarocadAssemblyClearance`.
- **Native `bolt`, `nut`, and Standalone `worm` `ModelNode`s (#5635, closes #5613)**: Added first-class parametric `bolt` and `nut` `ModelNode`s (sharing `ISO_FASTENER_DIMS` M3–M20 with `@barocss/barocad`, including `modelled=true` helical threads for `hex`, `socket`, and `button` heads), standalone `worm` `ModelNode`s (`ZA`/`ZI`, optional `mesh`), cycle-safe rigid wrapper transform tracking (`unwrapRigidPart` / `unwrapTransformNodeIndex`) for `bearing.shaft`, `key`/`retaining-ring`/`pin`, `bevel-gear.mesh`, and `worm.mesh`, and full `@barocss/barocad` compiler/decompiler round-trip parity.

### Fixed (`@barocss/cad-model`)
- Restored `ZA · required for throated wheel` edit-field option label in `editFieldsMachineElements.ts` matching `worm-history-form.test.ts`.

## [0.5.122] - 2026-12-27

### Added (`@barocss/barocad`)
- **Wave 5A Surfaces & SubD Grammar (#5627)**: Added `surface_extrude`, `surface_revolve`, `surface_loft`, `thicken`, `cap`, `surface_patch`, and `subd_box` statements.
- **Wave 5B Structural Frames & Instancing Metadata (#5631)**: Added `frame` (`rect`/`round`/`ibeam`/`channel`/`angle`), `gusset`, and `end_cap` statements plus compiler-authoritative `res.instances` template/instance metadata.

### Added (AnTT Formal Verification)
- **Wave 5A & 5B Zero-Hole Formal Specs & Differential Conformance (#5630, #5632)**: Added `BarocadSurfaceSubdInvariants.antt` and `BarocadFrameInvariants.antt` (**16 modules / 212 theorems / 317 native admitted declarations, 0 rejected, 0 holes**) and updated the CI AnTT fast path to build `barocss-barocad` transitively.

### Fixed (`@barocss/cad-sheet`, `@barocss/barocad`)
- **Order-Dependent Acute `sheet-flange` Bowtie & Coplanar `full`-Overlap Unfold (#5626, refs #5620)**: Clipped `f1bcut` radial bend-end rays against `yBot1` for acute bends (`th1 < 90°`), guarded all 3 `f2mcut` upper bounds, and classified orthogonally joined coplanar `full`-overlap end faces as side cuts in `checkThickness` (`105/108` strict+unfolding, `0` bowties).
- **`flex_pipe` & `bolt` Round-Trip Hardening (#5629, fixes #5625, #5616)**: Fixed `flex_pipe` `samples` guard/decompiler and `bolt` `extrude.from` / socket-hole round-trip.

## [0.5.121] - 2026-12-27

### Added (`@barocss/barocad`)
- **Wave 1 Mechanical Elements (#5612)**: Added `bearing`, `shaft`, `bevel_gear`, `worm_wheel`, `worm`, `bolt`, `nut`, and `cam` statements.
- **Wave 2 Plastic & Enclosure Features (#5615)**: Added `rib`, `boss`, `snap_fit`, `lip_groove`, and `vent` statements.
- **Wave 3 Sheet-Metal Features (#5619)**: Added `sheet`, `sheet_convert`, `flange`, `hem`, `louver`, and `corner_relief` statements.
- **Wave 4 Dynamic `flex_pipe` (#5622)**: Added exact arc-length-preserving 3D cubic Hermite centerline solver (`solveFlexPipeCenterline`) and `flex_pipe` statement with hollow tube wall, `min_bend_r` guard, and world-space placement/rotation propagation.

### Added (AnTT Formal Verification)
- **Waves 1–4 Zero-Hole Formal Specs & Differential Conformance (#5614, #5618, #5621, #5623)**: Added `BarocadMechanicalInvariants.antt`, `BarocadPlasticInvariants.antt`, `BarocadSheetMetalInvariants.antt`, and `BarocadFlexPipeInvariants.antt` (**14 modules / 185 theorems / 280 native admitted declarations, 0 rejected, 0 holes**) with continuous differential runtime checks across `@barocss/cad-parts`, `@barocss/cad`, `@barocss/cad-sheet`, and `@barocss/barocad`.

## [0.5.120] - 2026-12-27

### Added (`@barocss/barocad`)
- **High-Craft `BAROCAD_SYSTEM_PROMPT` Sculpting Guidelines & Multi-Station Loft Coupé Example (#5610)**: Added multi-part sculpting/kinematics guidance (multi-station `loft ... smooth=true`, `subtract` clearances, reusable `subassembly` + `repeat circular`, grounded `mate` pivots, layered PBR materials incl. tinted glass `opacity=0.35..0.5`) and upgraded the in-context example to a 37-body, 0-warning, 100%-strict-manifold sculpted coupé with wheel-arch cutouts, hollow 5-spoke wheels with brake rotors, tinted canopy, and `revolute` + `slider` mates.

### Fixed (`@barocss/barocad`)
- **Duplicate Declaration & Invalid `hole` Option Guards (#5609, fixes #5607, #5606, #5605, #5603)**: Rejected duplicate `render:`, `material`, and body/output declarations and invalid `hole` options cleanly during compilation.

## [0.5.119] - 2026-12-27

### Added (`@barocss/cad-model`, `@barocss/cad-parts`)
- **End-to-End Gear & Rack Pressure Angle `α` (`12°..35°`) (#5604, refs barocss/cad-studio#1531)**: Forwarded `pressureAngle` across `gear`, `internal-gear`, `bevel-gear`, and `rack` (node schema, feature specs, primitive builders, `editFields`, recursive cycle-safe `pressureAngleOf` mesh-chain inheritance in lowering and center-distance helpers), omitting default `20°` for byte-identical documents.

### Fixed (`@barocss/cad-parts`, `@barocss/cad-model`)
- **Non-20° Rack & Internal Gear Math, Default Fillet Radius Cap, and Non-Finite / Negative-`rhoMax` Guards (#5604)**: Enabled `12°..35°` in `gear-rack.ts`, replaced hardcoded `tan(20°)` in `gear-internal.ts` `spaceSpecOf`, capped omitted default `toolTipRadius`/`rootFilletRadius` at `0.8 * rhoMax` when `0.38 * m >= rhoMax` (exact `0.38 * m` preserved at `20°`), guarded `rhoMax <= 0` with `SELF_INTERSECTION`, preserved non-finite `pa` in `primitives.ts`, and replaced `?? 20` with explicit `=== undefined` checks across all 4 gear modules so JSON-serialized `null` is rejected cleanly.

### Chore
- **CI Provider Manifest & Timing Budgets (#5602)**: Synced physics provider manifest and CI timing budgets for `barocad`/`plm-streaming`.

## [0.5.118] - 2026-12-26

### Added (`@barocss/cad`, `@barocss/cad-model`)
- **Oblique, Drafted & SubD Tangent Holes and Double-Curved / SubD Open-Face Shells (#5599, fixes #5284)**: Extended hole and open-face shell modeling to oblique, drafted, and SubD tangent holes plus double-curved and SubD open-face shells, unifying counterbore callout node references and rejecting `Shell` selections that open every face of a solid.

### Fixed (`@barocss/cad`, `@barocss/barocad`)
- **Rect-Cylinder `R3` Fillet Square-Cap Fallback & Exterior Cylinder Chord/Flank Guards (#5598, fixes #5268)**: Fixed spurious square-cap fallback on split-body rectangle-cylinder union `R3` fillets by comparing exterior cylinder clip diameter against full tool run, and added `exteriorCylinderProtrusionIssue` vertex/control-point chord and flank overhang guards across clipped and concave unclipped tool ends to eliminate oblique far-side punch-through and lateral phantom fins.
- **Explicit SSI Seed Coverage, Pole-Adjacent Hermite Refinement & Seam-Lens Sliver Collapse (#5600, fixes #5158, #5261, #5114)**: Improved explicit surface-surface intersection seed coverage, pole-adjacent Hermite refinement, and seam-lens sliver collapse.
- **Non-Orthogonal Skewed & Drafted 3-Arm Setback Vertex Blends (#5590, refs #5103)**: Generalized hemisphere Hermite height-graph setback corners to skewed and drafted 3-arm stars with balanced trim/arc slope weights, curvature-adaptive knots, polar-cone loop duality and razor-wedge permutations, and multi-start ravine-aware unseeded projection with 195-station audit alignment.
- **BaroCAD `check` Top-Level Comparison Parsing, Call-Site/List `ExprDim`, `param` Range/`unit=` Scaling & Negative-Normal AABB (#5595, #5597, fixes #5589, #5591, #5593, #5596)**: Enforced call-site/list `ExprDim` unification without `isDryParam` accumulator poisoning, ternary list branch unification, `param` range/`unit=` scaling, negative-normal AABB correctness, pinned `isDryDim` dry-run parity, and explicit rejection of chained/compound/ternary top-level `check` comparisons.

### Performance (`@barocss/cad`, `@barocss/cad-model`)
- **Fast `copyCadData`/SubD Cloning & Dirty-Neighborhood Post-Boolean Validation (#5592, fixes #5155, #5148)**: Replaced `Object.fromEntries`/`Object.entries` cloning hotspots with primitive/tuple fast paths and prototype-getter lazy views, and scoped post-boolean validation to dirty/AABB-overlapping neighborhoods with 7-array B-Rep cache identity guards (SubD L4 `copyCadData`+`copyOwn`+GC reduced from ~39.5% to 12.7% CPU; 400-hole plate reduced from 26.7s to ~1.8–2.0s).
- **Accelerated Cam-Follower Contact Sweep (#5594, fixes #5099)**: Accelerated cam-follower contact sweep using analytic NURBS second derivatives, warm-start tracking, and zero-allocation culling with axial `v`-overlap, polar `uPeriodic`, outermost scan, and seed deduplication guards.

## [0.5.117] - 2026-12-26

### Added (`@barocss/barocad`)
- **Exact `(L, A)` Expression Dimension Algebra, Typed `ExprDim` Bindings, Pure `fn`/List Subscripts, Postfix Units & `render:` Guards (#5584, #5587, refs #5493, #5583, #5585, #5586)**: Added exact `(L, A)` physical length/angle expression dimension algebra with 12-decimal fractional exponent preservation, typed `param` `ExprDim` bindings, polymorphic sentinels, pure user-defined `fn` formulas and list subscripts in key-value arguments, postfix scalar units, strict `render:` sub-directive key-value validation, and explicit `mate ... gear` module/pressure-angle mismatch warnings even outside pitch contact.

### Performance & Architecture (`@barocss/cad`, `@barocss/barocad`)
- **`@barocss/cad/api#part` `-43.7 KB` Gzip Tree-Shaking Reduction (#5576)**: Slimmed the `@barocss/cad/api#part` bundle by `43.7 KB` gzip (`L9`) via pure NURBS and STEP module tree-shaking annotations.
- **Structural Eval LRU Cache, Fast Analytic `thread` & Lossless Round-Trip Solver Guards (#5581)**: Added a structural evaluation LRU cache, accelerated analytic `thread` synthesis, and hardened lossless `StudioDoc` ↔ BaroCAD round-trip and gear-phase solver guards.
- **Acyclic Compiler/Decompiler Split, Fixed-Point Round-Trip Oracle & AnTT Gear/Shell Proofs (#5577)**: Refactored `@barocss/barocad` into acyclic compiler/decompiler modules, added a Hungarian body-volume fixed-point round-trip oracle and STEP `FACE_BOUND` orientation verification, and proved AnTT formal gear-mesh and multi-open shell invariants.

### Fixed (`@barocss/barocad`)
- **Lexer, Unit/Ternary Expressions, Hangul/CAD Vector Glyphs, DoS Budgets & Statement Diagnostics (#5580)**: Hardened the BaroCAD lexer (`parseColor`/`parseIdent`), unit and ternary expression parsing, Hangul and CAD symbol vector glyphs, node/DoS evaluation budgets, and `mirror`/`pattern`/`loft` target ID diagnostics.

## [0.5.116] - 2026-12-26

### Added (`@barocss/barocad`)
- **BaroCAD v10 Internal Ring Gears, Linear `rack`, Unified Bipartite Gear+Rack Phase BFS, 2D Freeform `spline`, 2-Point 3D `strut` & Multi-Open-Face `shell` (#5571)**: Added internal ring gear modeling (`gear ... internal=true [rim=...]`), linear `rack` gears, unified bipartite gear+rack spanning-tree mesh phase BFS delivering `0.000000 mm³` B-Rep intersection, 2D freeform closed and open NURBS `spline` profiles with planar open-spline sweep round-trip parity, 2-point 3D `strut` members, and multi-open-face `shell open=[...]` hollowing.

## [0.5.115] - 2026-12-26

### Added (`@barocss/barocad`)
- **BaroCAD v9 Involute Gear Tooth `phase=<deg>`, Automatic Spanning-Tree Contact-Gear Mesh Phase Solver, `compiled.gears` Metadata & `mate ... gear` (#5564)**: Added involute gear tooth angular `phase=<deg>` rotation, an automatic spanning-tree contact-gear mesh tooth phase solver ($u_1 + u_2 \equiv 0.5 \pmod 1$) delivering `0.000000 mm³` B-Rep intersection across planetary and prime gear trains, `compiled.gears` pitch/axis/phase metadata export, and `mate ... gear` kinematic gear coupling with lossless `StudioDoc` ↔ BaroCAD round-trip parity.

## [0.5.114] - 2026-12-26

### Added (`@barocss/barocad`)
- **BaroCAD v8 Derived `let` Constants, CAD Math/Trig, Rounded-Corner `polygon`, 0-Boolean `gear`/`pipe`/`dome` Primitives & `repeat` Placement Loops (#5556)**: Added `let` derived constants alongside CAD math and trigonometry functions (`PI`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan2`, `sqrt`, `rad`, `deg`), analytic rounded-corner `polygon ... corner_r=<mm>` profiles, 2-node 0-boolean high-order parametric `gear`, `pipe`, and `dome` primitives with `1:1` decompiler round-trip parity across `teeth=6..200`, and `repeat circular` / `repeat linear` block placement loops.

## [0.5.113] - 2026-12-26

### Added (`@barocss/barocad`, `@barocss/cad`)
- **BaroCAD v7 Analytic `corner_r` Pipe/Frame Sweep, Grazing `subtract` Micro-Shift Recovery & STEP `CLOSED_SHELL` Manifold Gate (#5550)**: Added `path ... corner_r=<mm>` exact straight + circular torus-elbow `O(N)` analytic pipe/frame sweep supporting open paths, zero-leg S/C/3D-twist transitions, and closed wrap-around loops with `1:1` decompiler round-trip parity, added `25 µm` grazing/tangent `subtract` micro-shift recovery with explicit shift warning diagnostics, and enforced a STEP AP214/AP242 `CLOSED_SHELL` `.T.`/`.F.` dual-use `EDGE_CURVE` manifold verification gate.

### Fixed (`@barocss/cad`, `@barocss/cad-model`, `@barocss/barocad`)
- **`smoothDisplayMesh` 4 MB Packet Budget Cascade & Dielectric-vs-Metal PBR Prompt Realism (#5549)**: Raised `@barocss/cad-model` `smoothDisplayMesh` packet budget to 4 MB with a `q = 24 / 16 / 12` tier cascade and enforced the `@barocss/barocad` dielectric-vs-metal PBR prompt realism rule.
- **NURBS `surface-revolution` Poles/Signed Arc Center, Boundary `surfaceIsoclines` & Class-A Biharmonic/`G2`/`G3` Surfacing (#5548, refs #5233, #5209, #5210)**: Accepted axial poles on partial wedges with signed meridian arc centers in `surface-revolution`, added domain-boundary mold parting lines and fair per-component `maxPoints` budgeting in `surfaceIsoclines`, and added Class-A `fairSurface` 4th-order biharmonic descent, `C0`/`C1` interior multi-knot curvature comb/zebra diagnostics, and fan-patch `G2`/`G3` boundary matching.
- **STEP Missing/Empty PMI `targetFaceId` Guard & Coplanar `imprintContactFootprint` Clipping (#5547, refs #5203, #5204)**: Guarded missing or empty PMI `targetFaceId` references in `exportStep` with `BrepError('INPUT')` and clipped overhanging, enclosing, and flush coplanar mating footprints in `imprintContactFootprint`.

## [0.5.112] - 2026-12-26

### Added (`@barocss/barocad`)
- **BaroCAD v6 Helical Coil Springs, ISO 68-1 Metric Threads, 3D Vector Emboss/Engrave & Recursive Subassemblies (#5545)**: Added C1 cubic NURBS 3D `helix` coil springs (right/left-handed with closed-form volume and refusal guards), external and internal ISO 68-1 helical B-Rep `thread` modeling with target-center defaults and disjoint overlap refusal guards, zero-DOM/zero-font 3D vector `emboss` and `engrave` across all 6 faces with thin-sheet back-face protection, and recursive `subassembly` instancing with exact 3D affine transform composition, mate propagation, material overrides, and cycle/duplicate template isolation guards.

## [0.5.111] - 2026-12-26

### Added (`@barocss/barocad`)
- **BaroCAD v5 Selective Edge Filters, Smooth 3D Spline Paths, Angled Sketch Planes, Incremental Evaluation & Fast Watertight Shell Fallback (#5543)**: Added selective edge filters (`edges=all|top|bottom|vertical|outer`) on `fillet` and `chamfer` with strict vertical edge thresholds and 0-match diagnostics, smooth 3D spline `path` sweeps and angled sketch planes (`rot`/`tilt`) with exact `decompileStudioDocToBarocad` round-trip parity, incremental minimal-dependency sub-doc slice evaluation with root-cause kernel error surfacing, and a fast watertight offset-loft `shell` fallback with strict thickness and plane orientation guards.

## [0.5.110] - 2026-12-26

### Added (`@barocss/barocad`)
- **BaroCAD v4 Complete Grammar, Full Render Spec & Headless Benchmark Verifier (#5541)**: Completed the `@barocss/barocad` v4 language grammar and compiler with `ellipse`, `sweep`, `draft`, `mate`, and `study:` constructs, full `material` (`clearcoat`/`emissive`) and `render:` (`background`, `fov`, `ground_shadow`, `section`, `turntable`, `output`, `camera pos/target`) specifications, and the `verifyBarocadScript` headless benchmark verifier.
- **BaroCAD v3 Modeling Features, Extended Render & Lossless `StudioDoc` Decompiler (#5540)**: Added `shell`, `hole`, `pattern linear`/`circular`, `slot`, and `transform` modeling features, extended material/render grammar support, and `decompileStudioDocToBarocad` for lossless `StudioDoc` ↔ BaroCAD round-trip conversion.

## [0.5.109] - 2026-12-26

### New Packages (`@barocss/barocad`)
- **`@barocss/barocad` Declarative Parametric CAD + PBR Render DSL & Compiler (#5538)**: Added the new `@barocss/barocad` package implementing the BaroCAD v2 declarative parametric CAD + PBR Render language parser, safe expression evaluator (hardened expression lookup, unary depth limits, and `//` comment preservation), and `StudioDoc` B-Rep compiler with body appearances keyed by terminal `nodeIdx`.

### Core Kernel & Direct Edit
- **Co-Translated Tangent Fillet Cylinders in `transform-face` & NURBS Knot Domain Validation (#5536, refs #5534, #5160)**: Co-translated tangent fillet cylinders during direct-edit `transform-face` operations in `@barocss/cad` and added NURBS knot domain validation in `@barocss/plugin-vcarve-text`.
- **Trimmed SubD/NURBS Shell Patches & Freeform Fillet Section Tolerance (#5525, refs #5305)**: Added support for trimmed SubD/NURBS shell patches, clamped Greville/`meetsOf` knot domains with `splitAtVerts` knot snapping, and tightened freeform fillet section tolerance.
- **Rail-Revolve Pole Pinching, Thicken Radial Wrinkles & Partial `angleDeg` (#5524, refs #5465)**: Eliminated rail-revolve pole pinching and thicken radial wrinkles, and added partial `angleDeg` revolve support.

### Plugin Runtime & Physics
- **Wasm `br` Meter Exit / OOM Probes, CCD / Drop-Settle CoM & Tilt, and PBF / Cloth Collisions (#5527, refs #5179, #5194, #5195)**: Fixed Wasm `br` meter-exit and OOM probes with branch label bounds validation in `@barocss/plugin-runtime`, and fixed CCD/drop-settle center-of-mass and tilt handling, PGS Coulomb friction impulse accumulation, and PBF/cloth collisions in `@barocss/physics`.

### CAE & Analysis
- **Multi-Domain Structural, Mechanical & Physics P2 Fixes (#5535, refs #5208, #5207, #5206, #5205, #5163)**: Resolved 5 structural, mechanical, and physics defects across `@barocss/cad-cae` and `@barocss/physics`, including `modal-buckling-fea` invalid material `RangeError` diagnostics.
- **Wave 54 Multi-Domain CAE Physics & Guard Fixes (#5533, refs #5236, #5235, #5234, #5232, #5231)**: Resolved multi-domain CAE physics and numerical guard defects, including preserving the `+i * nj^2 * phaseScale` TM limit at critical angle.
- **Reverse-Engineering, Midsurface, Tolerance-Stackup & LBM CFD Fixes (#5532, refs #5178, #5175, #5174, #5173)**: Hardened `fitCylinderRansac` against 20%+ outliers with k-NN local-normal and normal cross-product axis hypotheses, guarded Pass-2 NaN in `reconstructFlangeBrepFromScanCloud`, and fixed midsurface, tolerance-stackup, and LBM CFD defects across `@barocss/cad-cae` and `@barocss/plugin-convergent-mesh`.
- **Piping Routing, Robotics Self-Collision, 5-Axis Pole/Plunge & CLT `Qbar16/26` Coupling (#5531, refs #5172, #5171, #5168, #5167)**: Fixed piping CoG/detours/clashes/roughness, excluded N-DOF coincident spherical wrist ancestor chains in robotics self-collision audits, fixed 5-axis southern pole/plunge paths, and corrected CLT `Qbar16/26` coupling.
- **ECAD, BIM, Multiphysics & FDTD Correctness Fixes (#5529, refs #5184, #5183, #5181, #5180)**: Resolved ECAD, BIM, multiphysics, and FDTD correctness bugs including critical-angle ULP handling and NaN IoT threshold guards.
- **CMM/GD&T Alignment & Bonus Cap, Cliff-Free DFM Cost & Pockets, and Unilateral Workholding (#5528, refs #5189, #5169, #5188, #5186)**: Fixed CMM/GD&T alignment, bonus cap, and QIF XML escaping, implemented cliff-free DFM cost and `+X/+Y`/tilted-mesh pocket analysis, and fixed unilateral workholding and soft-jaw exterior chain filtering.
- **Structural CLT/SRS/Fatigue/Plates, Space-Frame DSM & Mechanical Solvers (#5526, refs #5198, #5197, #5196)**: Fixed structural CLT, SRS, fatigue, plate, and space-frame DSM solvers (with scaled partial pivoting and relative singularity guards in `solveLinearSystem`) alongside mechanical shaft, Cardan, bearing, pressure-vessel, and gear solvers.

### SDKs (`cad-model`, `cad-projection`, `cad-frames`, `cad-interop`, `plugin-*`)
- **3D Fasteners, TNP Rematch, MJCF/Stability, Tilted Contact, Section Sheets & Standalone Shell (#5537)**: Resolved core SDK defects across `@barocss/cad-model`, `@barocss/cad-projection`, `@barocss/cad-interop`, and `@barocss/cad-parts` covering 3D fasteners, TNP rematching, MJCF export/stability, tilted contact, section sheets, and standalone shell generation.
- **Frames, Interop, Convergent Mesh & PLM Streaming P1 Fixes (#5530, refs #5192, #5182, #5177, #5176)**: Resolved P1 correctness defects across `@barocss/cad-frames`, `@barocss/cad-interop`, `@barocss/plugin-convergent-mesh`, and `@barocss/plugin-plm-streaming`.

## [0.5.108] - 2026-12-26

### Added
- **QA Engine Oracles & Parity Gates (#5519, refs #5454)**: Added the INV-6 `maxFaces` oracle, `KernelPart` ↔ `StudioPart` parity verification, 144-cell rectangular pattern gate, and Steinmetz precision oracle to `qa-engine`.

### Fixed
- **Kernel Part Suppression, 1024-Cell Pattern, Concave Inner-Corner Chamfer & Analytic `thickenSolid` (#5521, refs #5452)**: Implemented `KernelPart.suppressed`, scaled rectangular feature patterns to 1024 cells, fixed concave inner-corner chamfers, and added analytic `thickenSolid`.
- **Oblique-Trimmed Torus Slabs in `generalShell` & 4-Edge Arch Fillet Speedup (#5522, refs #5448)**: Added support for oblique-trimmed torus slabs in `generalShell` and accelerated 4-edge arch fillet synthesis.
- **Cylindrical Face Rotate Guard, Radial Hole Angle, Loft Section Linking, Var-Fillet Shell Face Grouping & Thicken Fold Guard (#5520, refs #5337)**: Guarded cylindrical face rotation, restored radial hole angle orientation, linked loft sections, grouped variable-fillet shell faces, and blocked extreme thicken self-folds.
- **Convergent Mesh, TPMS Lattice & Plastics Enclosure Hardening (#5518, refs #5470, #5429)**: Fixed hybrid boolean T-junctions, repair weld counts, converted mesh decimation, single-body TPMS generation, blob lifecycle cleanup, and plastic enclosure safe limits.
- **Replace-Face Split/Healed Solid Admission, Localized BOM Tables & Louver/Frame Diagnostics (#5517, refs #5428)**: Admitted split and healed solids in `replace-face`, localized BOM table headers/labels, and cleaned up sheet-metal louver unfold and frame diagnostics.
- **Sketch Graph, Curve Math, Plastic Validation & Face-Guide Guards (#5516)**: Hardened 2D sketch graph construction, curve math edge cases, plastic feature validation, and projection face-guide guards across `@barocss/cad-model` and `@barocss/cad-projection`.
- **RHS R6 Envelope Butt, Symmetric Closed-Loop Butt Pairs & Default Cope Corner Mode (#5515, refs #5422)**: Allowed RHS R6 envelope butt joints, normalized symmetric closed-loop butt pairs, and defaulted structural frame corners to Cope mode.
- **Non-Finite Sketch/Interop Guards & `Polygon.beziers`/Rules Preservation (#5514)**: Added non-finite input guards across sketch and interop boundaries while preserving `Polygon.beziers` and rules metadata.
- **Sketch Patterns, Conflict Diagnostics, `explodeText`, `vectorNetwork` & `project3d` Hardening (#5513)**: Hardened sketch patterns, constraint conflict handling, `explodeText`, `vectorNetwork`, and `project3d` in `@barocss/cad-model/sketch`.
- **Out-of-Bounds Break View Rejection & Non-Finite Projection Guards (#5512, refs #5437, #5406, #5405, #5402, #5401, #5399)**: Rejected out-of-bounds drawing break views and added non-finite numeric guards across `@barocss/cad-projection`.
- **Open-Bottom Mold Core/Cavity Split & Side-Core/Shut-Off Loop Handling (#5511, refs #5473)**: Fixed open-bottom shell core/cavity splitting, auto-inferred side cores, and `toolingPlan` side-core/shut-off loop handling in `@barocss/plugin-mold-plastics`.
- **Thin-Wall/Hole-Preserving Hex8 Voxelizer, C3D8I Bending Modes & Cylindrical Pin BC (#5510, refs #5459)**: Upgraded `@barocss/cad-cae` with thin-wall/hole-preserving Hex8 voxelization, C3D8I incompatible bending modes, and cylindrical Pin boundary conditions.
- **Exact Sheet Thicken, `cap(sheet)` Downstream Shell Guard, Trimmed Bounds & Closed 2D Sketch Patch (#5509, refs #5458, #5445)**: Fixed exact sheet thickening, guarded `cap(sheet)` for downstream shells, tightened trimmed surface bounds, and fixed closed 2D sketch surface patches.
- **Direct-Edit Defeature Corner Blends, History-Free Auto-Reblend & Disjoint Boss Union Guard (#5508, refs #5450)**: Fixed direct-edit defeature corner blends, history-free delete-face/offset auto-reblending, and disjoint boss union guards.
- **Cylinder-Pipe Fillet G1 Saddle Chains & Nearest-Branch Seam Stations (#5507, refs #5486)**: Preserved G1 curved saddle chains and nearest-branch seam stations for cylinder-pipe fillets.
- **Canonical `faceA|faceB` Edge Naming in `sewSolid`/`sewBreps` & Edge ID Fallback (#5506, refs #5446)**: Assigned canonical `faceA|faceB` edge names in `sewSolid`/`sewBreps` and resolved edge ID fallbacks in `part-finish`.
- **Cylindrical Wrap Half-Turn/Axis/Probe-Depth & Hangul Text-Relief Fallback (#5505)**: Fixed cylindrical wrap half-turn, axis, and probe-depth handling alongside Hangul text-relief fallback rendering.
- **Full-Circle Concentric/Tangent Constraint Persistence & GCS Non-Finite Guards (#5504)**: Persisted paired full-circle concentric/tangent constraints, guarded non-finite GCS solver inputs, and migrated `equalRadii`/`concentric` constraints.

## [0.5.107] - 2026-12-26

### Added
- **Generalized Full-Round Fillet for Arbitrary Planar Orientations (#5502, refs #5465)**: Generalized Full-Round Fillet (`full-round` in `@barocss/cad` and `fullRoundOf` in `@barocss/cad-model`) from hardcoded `+Z`-only XY rectangles to arbitrary planar rectangular orientations (`±X`, `±Y`, `±Z`, and tilted off-origin ribs) using exact right-handed orthonormal frames (`det = +1`) with zero drift on untouched faces.

## [0.5.106] - 2026-12-25

### Fixed
- **SubD Single-Edge Bevel Termination, 100% Crease Chamfer Guard & Exact Linear UV PCurves (#5499, refs #5484, #5475)**: Implemented clean quad+tri open-end termination for SubD single-edge bevel (`0` n-gons, `0` self-intersections), added a shared `isTangentEdge` guard fixing false `TANGENT_FACES` rejections on 100% crease chamfers, and emitted exact linear iso-parameter UV `pcurve`s on all SubD B-Rep coedges for `measureBrepEdgeContinuity`.
- **Axial Plane-Cylinder `split-line` & Partial-Cylinder Analytic `offset-face` (#5500, refs #5455)**: Added axial plane-cylinder `split-line` (`|dot(n_plane, a_cyl)| <= 1e-6`) via `splitFaceAlongCurvesPartial` alongside exact analytic annular-sector `offset-face` on silhouette and axial-split partial cylindrical sub-faces.

## [0.5.105] - 2026-12-25

### Fixed
- **Symmetric Frame Corner Trim Ordering & Cut List Weld-Bead Mass Reconciliation (#5492, refs #5476, #5479)**: Canonicalized symmetric frame corner trim ordering (3 rows `4/2/2`, `0.000 mm` diff) and reconciled Cut List accessory plate and weld-bead mass totals (including `physicalOverride.massKg`).
- **Self-Master Derived Part Isolation & Non-Finite Sketch Pattern/Hole Guards (#5494, refs #5474, #5478)**: Isolated same-document `selfMaster` derived part parameters and outputs with live fingerprint detection, and added non-finite/non-positive radius guards in sketch pattern and `circleHoleLoop` helpers.
- **Stacked-Loft-Shell Open Rim TNP Remapping & Coexisting Single-Edge Fillet Delete Face (#5495, refs #5488, #5471)**: Remapped stacked-loft-shell open rim TNP edge names to surviving-face names (`24/24`) and allowed Delete Face healing on coexisting single-edge circular fillets and chamfers.
- **Twist-Law Sweep Admission Guards & Scale-Aware Loft Bézier Guide Tolerance (#5496, refs #5485, #5469)**: Added degenerate/zero-length spine and non-finite `twistLaw` admission guards in `buildTwistLawSweepSolid`, and applied scale-aware tolerance to loft cubic and quadratic Bézier guides.
- **Associative 3D Sketch Projection Re-Evaluation, Post-Offset Corner Fillets & Downstream Propagation (#5497, refs #5482)**: Recalculated associative 3D sketch projections on parent resize, preserved exact analytic post-offset corner fillets (`arcOf`), and propagated updates through downstream offsets and patterns.

## [0.5.104] - 2026-12-25

### Added
- **Exact Analytic Rolling-Ball B-Rep for 6-Valent Alternating Teddy Bear Corners (#5487)**: Added exact analytic rolling-ball B-Rep synthesis for 6-valent alternating convex/concave "Teddy Bear" corners supporting both `'hollow'` and `'raised'` solutions with `0.000136°` G1 continuity, exact volume duality, and Pillar 1 planar inner-loop containment guards.
- **End-to-End Fillet `cornerSolution` Wiring (`'hollow' | 'raised'`) (#5489)**: Wired `cornerSolution` (`'hollow' | 'raised'`) across `@barocss/cad` (`part-model`, `api/spec`) and `@barocss/cad-model` (Zod `CoreModelNodeSchema`, `FEATURE_SPECS`, create/re-edit fields, and command registry), and fixed split-coplanar far-end wall `split_cap` handling.

### Performance
- **CI Test Parallelization (#5490)**: Sharded `cad-cli` 3-way with interleaved distribution, parallelized Wave 3 plugins 4-way without serialization, and applied Longest Processing Time (LPT) scheduling across CI test jobs.

## [0.5.103] - 2026-12-25

### Added
- **Analytic 2D Sketch Parametric Standard Profile Generators (#5480)**: Added `buildInvoluteGearProfile2D` (dynamic `<= 1024` segment budget for `z = 6..120`, exact involute flanks, arc-bulge tips/roots, optional bore & DIN 6885 hub keyway with corner-hypotenuse rim check), `buildBoltCircleProfile2D` (PCD holes with overlap/clearance validation & `skipIndices`), `buildKeywayShaftProfile2D` (`shaft`/`hub` modes with exact `Math.tan(remainingSweep / 4)` arc bulge), `buildHexNutProfile2D`, and unified `buildParametricSketchProfile2D` SSOT dispatcher in `@barocss/cad-model/sketch`.
- **Associative 2D Sketch Linear & Circular Pattern Engine (#5481)**: Added `createAssociativeSketchPattern`, `syncAssociativeSketchPatterns`, `updateAssociativeSketchPattern`, `explodeAssociativeSketchPattern`, and `deleteAssociativeSketchPattern` in `@barocss/cad-model/sketch` with `CoreModelNodeSchema` / `FEATURE_SPECS` `SketchNode.patterns` parity, exact `Polygon.beziers` / `hv` / `rules` / `ellipse` preservation, cycle & prefix-collision guards, and source-edit auto-sync.

## [0.5.102] - 2026-12-25

### Added
- **Per-Operation & Drill Tool Overrides in `camPackage` / `output_cam_package` (#5468, refs #5456)**: Added `drillToolDiameter` and `operationTools` overrides to `camPackage` and `output_cam_package`, enabling independent drill and per-operation tool diameter selection across multi-operation CAM setups.

### Fixed
- **CAM WCS (`G54`–`G59`), Fanuc Safety Modals & Internal Hole Zero-Clearance Gate (#5460, refs #5449)**: Enforced WCS (`G54`–`G59`) and Fanuc `G43 Hn` / `G49` / `G91 G28 Z0` post-processor safety modals, wired an unconditional `auditGCodeSafetyModals` post-condition gate in `emitGatedGCode`, and added an internal hole zero-clearance (`toolDiameterMM >= holeDiameterMM`) safety gate.
- **`extrude` `direction: -1`, Single-Segment `plane-along-path`, Boolean `revolve` `leafBodies` & Feature `renumber` (#5466, refs #5463, #5462, #5461)**: Honored `extrude` `direction: -1` for both `op: 'new'` and `fromObject`/boolean terminations; supported single-segment `plane-along-path` loop sketches with explicit `seg.end`; recorded boolean `revolve` consumption in `leafBodies`; and fixed `renumber` / `spliceRolledBackSuffix` remapping for `mirror`, `curve-body-pattern`, `revolve`, and `bearing`.
- **Exact MTD Interference Penetration Depth & Miter-Delta Ruled-Surface Thicken Normals (#5468, refs #5464, #5451)**: Replaced bounding-box interference estimates with exact geometric minimum translational distance (MTD) penetration depth via `computeIntersectionDepthMm` (preserving coaxial press-fit band thickness), and fixed miter-delta `ruledSurface` and angle-weighted `thickenSheetBrep` normals to eliminate false `[OFFSET_FOLDS]` rejections on gentle arc ruled surfaces.

## [0.5.101] - 2026-12-25

### Performance
- **SubD→B-Rep Multi-Seam Chamfer Speedup (#5453, refs #5438)**: Optimized `rolling-ball-loft.ts` and guarded `CORNER_NUDGES` in `analytic-surface.ts`, delivering a 2.45× performance speedup alongside full multi-seam chamfer support on SubD-converted B-Rep solids.

### Fixed
- **Mesh-to-CAD Section/Decimate Binding, PDF 1.4 Hangul/CJK CID Encoding & SubD Multi-Patch Chamfer (#5453, refs #5444, #5436, #5438)**: Added `sliceTargetBody` and `BAD_REFERENCE` guards for `fit-mesh-section`, `decimate`, and `convert-mesh-to-cad`; implemented PDF 1.4 Type0/CIDFontType0 Hangul/CJK encoding (`/F3`/`/F4`, `UniKS-UTF16-H`) with `substitutedChars` reporting; and enabled multi-seam chamfering on SubD→B-Rep patches.
- **Equal-Radius Steinmetz Saddle Constant-Radius Fillet & 3D Spline Loft/Sweep (#5447, refs #5441, #5423)**: Fixed constant-radius (`R1`/`R2`) filleting across all 4 equatorial arcs of equal-radius Ø24 ±30° Steinmetz saddles while removing internal `R10.3b` strings; enforced evaluated curve monotonicity for 3D spline guide lofts, C1 knot-width matching, and quadratic→cubic elevation for non-planar `sectionLaw` sweeps.
- **2.5D CAM Depth & Tool Bounds, URDF Topology/XML & LDraw MPD DAG Guards (#5443, refs #5434, #5435, #5439)**: Enforced 2.5D CAM inverted cut-depth safety guards (`bottomZ < topZ`) and `[CAM_INVALID_TOOL]` bounds validation in `camPackage`/`camPreview`; rejected URDF kinematic cycles, zero-axes, and negative masses with proper XML escaping; and added a memoized `O(V+E)` LDraw MPD DAG DoS/OOM guard (`< 1 ms` rejection).

## [0.5.100] - 2026-12-25

### Added
- **Permanent `FEATURE_SPECS` Schema Parity CI Gate (#5421, refs #5410)**: Added a permanent CI schema parity gate synchronizing `FEATURE_SPECS` across `@barocss/cad-model` and `@barocss/cad-sheet`.
- **Open 2D Sketch Paths, General Circular Arcs & Fill Cut Border Margin (#5416, refs #5403)**: Added support for open 2D sketch paths in curve cut patterns, general circular arcs, and configurable fill cut pattern border `margin`.

### Performance
- **Bundle Headroom — Layer-0 SSOT Deduplication Pass 2 (#5431)**: Deduplicated Layer-0 helpers across `@barocss/cad` (`-3,019` net lines), reducing `@barocss/cad/api#part` from `1344.1 KB` to `1329.3 KB` gzip (`15+ KB` headroom).

### Fixed
- **Draft Side-Edge TNP Rematch, `surface-emboss` Wrap Plane Alignment & Live Skeleton Patch/Extrude/Sweep (#5425, refs #5415, #5409, #5417)**: Fixed draft side-edge topological naming rematch, aligned `surface-emboss` `wrap` projection planes, and hardened live `skeleton → surface-patch`, 3D Bézier extrude preservation, and closed filleted loop sweep.
- **`extendToNext` Cubic Bézier Guard & `sheet-lofted-flange` 3D `bendRadius`/Thickness Limits (#5421, refs #5407, #5411)**: Guarded `extendToNext` against cubic Bézier segments and enforced 3D `bendRadius` and thickness limits on `sheet-lofted-flange`.
- **Sheet-Metal Post-Flange 2-Bend Corner Relief, Auto-Butt Adjacent Flange Defaults, Thickness-Edit Corner Sweep & Span Guard (#5418, refs #5398)**: Fixed post-flange 2-bend corner relief, applied auto-butt adjacent flange defaults, regenerated corner sweeps on thickness edits, and added the `[SHEET_THICKNESS_EXCEEDS_SPAN]` guard.
- **Circular Hole Pattern Source, Multi-Step Adjacent Draft & Filleted Projection `sideTags` (#5404, refs #5397, #5396, #5325)**: Fixed `circular-feature-pattern` hole source resolution, stepped multi-wall adjacent draft geometry, and associative filleted projection `sideTags`.
- **Direct Stacked-Loft Shell & `finishBrepEdges` 12 s Hard Budget (#5395, refs #5388, #5384)**: Added direct stacked-loft shell generation (`stacked-loft-shell.ts`) and enforced a 12 s hard budget (`[FILLET_BUDGET_EXCEEDED]`) in `finishBrepEdges`.
- **Mounting-Boss Rib Clipping, Shell-Floor Rib Binding, Sheet Bend Clearance, NURBS Circular Domes & CI AnTT Cold-Cache Hardening (#5394, refs #5372)**: Clipped mounting-boss ribs to host bounds, bound shell-floor attached ribs, enforced `[SHEET_BEND_CLEARANCE]` guards, supported NURBS/analytic circular face domes, and hardened `cad-ci.yml` AnTT cold-cache execution.

## [0.5.99] - 2026-12-25

### Added
- **Spec Track 1 — Permanent 7×9 `Shape × Operation` Matrix Gate & Sketch Fixes (#5386, refs #5370, #5366, #5354, #5368, #5349)**: Added a permanent 7×9 `Shape × Operation` sketch verification matrix gate covering all canonical sketch shapes and operations, alongside 5 sketch correctness fixes uncovered by the matrix.
- **AnTT Formal Conformance for Waves 4A–5A (#5390, refs #5360, #5371, #5374, #5378, #5376, #5386)**: Added 10 zero-hole formal AnTT theorems (bringing the total to 94 theorems, `admitted=164/rejected=0`) and runtime differential conformance checks across Waves 4A–5A and Spec Track 1.

### Performance
- **Speed Track — `tsgo` Default Type-Check/Build & CI Cache Isolation (#5387)**: Integrated `@typescript/native-preview` (`tsgo`) as the default type-check and workspace build accelerator with isolated CI cache keys.
- **Bundle Headroom — Layer-0 SSOT Deduplication (#5392)**: Deduplicated Layer-0 `vec3`/SSOT/NURBS/surface helpers to reclaim bundle headroom, reducing `@barocss/cad/api#part` from `1344.9 KB` to `1333.0 KB` gzip.

### Fixed
- **Wave 5B — Sketch Transform Constraints, `hv`/Ellipse Orientation & `Polygon.beziers` (#5391)**: Preserved sketch constraints, horizontal/vertical and ellipse orientation, and `Polygon.beziers` metadata across 2D sketch transforms in `@barocss/cad-model`.
- **Wave 5A — Direct-Edit Wedge Move-Edge, Split-Line Half-Face Offset, Compound Delete-Face & `Polygon.beziers` Preservation (#5378, refs #5365, #5373, #5367, #5364, #5356)**: Fixed wedge move-edge geometry, split-line half-face offset, compound delete-face healing, and `Polygon.beziers` preservation.
- **Wave 4D — Watertight V-Carve, 2mm Shell USB-C Cutout, Gear/Drive Interference & Sheet Bend Table BD Parity (#5376, refs #5321, #5315, #5313, #5312)**: Fixed watertight V-carve toolpaths, 2mm shell USB-C cutouts, gear/drive interference checks, and sheet-metal bend table bend-deduction parity.
- **Wave 4C — Open-Sheet Sew/Fillet, G2 Extend/Patch Guards, Guided Loft & TPMS/Trim/Blend (#5374, refs #5330, #5329, #5319, #5317)**: Fixed open-sheet sew/fillet stability, G2 surface extend/patch guards, guided loft auto-reverse/midpoint handling, and TPMS/trim/blend mesh operations.
- **Wave 4B — Curved-Pipe Shell, Draft Sign-Flip TNP, Sphere Split & Gear Interference Perf (#5371, refs #5348, #5347, #5320, #5324)**: Fixed curved-pipe shell generation, draft sign-flip topological naming, sphere splitting, and gear interference performance.
- **Wave 4A — Sketch Cubic Bézier Preservation, Crescent Miter Cap & GCS Drag-Recovery/DOF (#5360, refs #5350, #5342, #5328, #5341, #5323)**: Preserved cubic Béziers in `joinOpen`/`offset`, capped crescent miter spikes, and fixed GCS drag-recovery and redundant DOF detection.

### Documentation
- **Engineering Governance — `AGENTS.md` Rule 11 (#5389)**: Documented Rule 11 covering the self-improving loop, matrix spec gates, and `tsgo` default workflow.

## [0.5.98] - 2026-12-25

### Added
- **AnTT Formal Specifications & Differential Conformance (#5344)**: Added machine-checked AnTT formal theorems and differential conformance tests covering the Dec 24 geometry, B-Rep, and sketch waves (`#5309`, `#5310`, `#5311`, `#5314`, `#5316`, `#5326`).

### Performance
- **Bounded Resilient Fillet/Shell Ladders & 27× Faster Incremental GCS3D Rank Diagnostics (#5334, refs #5303, #5295, #5223)**: Bounded resilient fillet and shell fallback ladders to eliminate unbounded retry latency and introduced incremental GCS3D rank diagnostics delivering a 27× solver speedup.

### Fixed
- **Bundle Budget Layer-0 Math SSOT & Shell-Resilient Regression Fixes (#5346, #5345, refs #5332, #5333, #5338, #5339)**: Deduplicated Layer-0 math/geometry SSOT helpers to satisfy the `api#part` bundle budget, fixed the `shell-resilient` unnamed-face test, and resolved `analytic-boolean` quadrature/edge-touch and `cad-cli` `fea-mesh-convergence` regressions.
- **Replace-Face Open Sheet, Arbitrary-Axis Wrap/Boss Relief & Open-Arc Pipe Dedup (#5316, refs #5296, #5291, #5277)**: Hardened `replaceFace` for open sheet bodies, supported arbitrary-axis wrap/boss relief projections, and deduplicated open-arc pipe path segments.
- **Steinmetz Saddle Fillet, 360° Revolve Dome, Delete-Face Heal, Drafted Cone Shell & Split Offset-Face (#5310)**: Resolved Steinmetz saddle fillet seams, 360° revolve dome poles, fillet delete-face healing, chamfered/drafted cone shell geometry, and split offset-face topology.
- **B-Rep Boolean Stitch, Seam Winding, Steep Ellipse Fit & Curved UV Tessellation (#5314, refs #5290, #5271, #5265, #5264)**: Fixed analytic boolean stitch parity, `seamHalves` winding orientation, steep ellipse fitting, and curved UV surface tessellation.
- **Circle Region Virtual Splitting, Collinear Edge Dedup, Arc Center Drift, Keyway/Gear/Thread & `editCommand` Parity (#5311, #5326, #5322, refs #5308, #5304, #5270, #5318)**: Fixed circle region virtual splitting, deduplicated post-split collinear overlapping edges in `extractPlanarRegions`, re-projected arc centers for small transform drift in `buildProfileLoop`, and hardened keyway/gear/thread/gizmo geometry and `editCommand` parity.
- **Surface Sweep, Trim, Sew, 3D Sketch Solver & SubD Self-Intersection (#5309, refs #5301, #5286, #5273, #5274, #5275, #5285)**: Fixed surface sweep framing, surface trim/sew boundary robustness, 3D sketch solver convergence, and SubD self-intersection handling.
- **Robot Pure-Assembly Root, ECAD KiCad Keepout/3D-Height/Enclosure Rim & Multiphysics Domain Guards (#5307, refs #5293, #5298, #5294)**: Fixed pure-assembly robot root resolution, KiCad keepout/3D-height/enclosure rim interoperability, and multiphysics domain guards.
- **FEA/Thermal/LBM, Curvature/Measure/Draft, CAM G-Code Gates & Specialty Solvers (#5306)**: Resolved Wave 1A P1 fixes across FEA, thermal, LBM, curvature/measure/draft diagnostics, CAM G-code verification gates, cycloidal drives, magnetic, and vacuum solvers.

### Documentation
- **Baseline-First Regression Prevention & Lockstep Gates (#5343)**: Documented Rule 10 baseline-first regression prevention, fresh-build, bundle-budget, and AnTT lockstep gates in `AGENTS.md`.

## [0.5.97] - 2026-12-24

### Fixed
- **C0 Knot Sheet Split, 3D Spline Frame Projection, Cap-Role TNP Expect & Open-Arc Closure (#5272, #5279, refs #5277, #5280)**: Integrated `computeSheetMeanNormal` across non-degenerate knot spans to avoid C0 interior knot derivative crashes in `splitSolidWithSheet`; projected 3D splines onto active orthonormal plane frames in `splitSolidWithCurve`; scoped `checkExpected` cap-role comparisons to eliminate false `[REFERENCE_MOVED]` failures on >3× extrude height growth; stopped `@barocss/cad-model` open-arc helpers from wrapping 1-segment open arcs to 360°.
- **Rational NURBS Loft Weights & COPV/VIV Diagnostics (#5242, #5243, #5245)**: Preserved homogeneous rational NURBS weights, unified section knot bases, and split C0 creases in `loftSurfaceSheet`; diagnosed COPV Clairaut polar-boss aperture bridging and resolved super-resonant VIV lock-in contradictions.
- **Actuator E-Stop Peak Torque & Link Inertia (#5249, #5252)**: Resolved bidirectional E-stop peak torque underestimation, mid-cruise outstretched load inertia misses, and null-doc/shifted-CoM link inertia.
- **Mimic/Cam Follower Limits & 3D Rodrigues Cam Support (#5251, #5254)**: Enforced mimic/cam follower path limits, sparse waypoint state hold, full 3D Rodrigues cam support, and workspace follower-limit filtering.
- **Flexible Slot Mates, Dead-Center Escape & Mirror/Hinge-Cable (#5250, #5255)**: Supported flexible sub-assembly slot mates, multi-DOF dead-center escape, off-origin/handed mirror overrides, and rotated hinge-cable obstacle checks.

## [0.5.96] - 2026-12-24

### Fixed
- **Concave Step-Ledge Draft Wedge Clamp (#5262, #5266)**: Clamped draft wedge expansion to `0` at concave step-ledge boundaries in `part-face-finish.ts` to prevent `shell self-touches` on Draft after multi-face extrude.

## [0.5.95] - 2026-12-23

### Added
- **Opposite-Direction Negative Extrude & Simultaneous Multi-Face Extrude (#5259, #5260)**: Allowed negative one-side extrude heights (`min: -10000`) and simultaneous multi-face extrude (`join`/`cut`/`new`).

## [0.5.94] - 2026-12-23

### Added
- **Exact Analytic Split by Sketch Curve & Split by Surface (#5256, #5257)**: Added analytic curve/surface solid splitting in `@barocss/cad` and `@barocss/cad-model` with AnTT verification.
- **Phase 3 Nonlinear Sheet-Metal Forming & Springback CalculiX Export (#5239, #5253)**: Added nonlinear sheet-forming CalculiX deck export and springback analysis in `@barocss/cad-cae`.

## [0.5.93] - 2026-12-23

### Added
- **Phase 2 Spring/Damper Mates & Multi-DOF Rigid Contact/Friction Solver (#5238, #5246, #5248)**: Added spring/damper mates, multi-DOF rigid contact/friction solving, and `KinematicsAndContact.antt`.

### Fixed
- **TNP Heal, CRDT Cycles, Anti-Tunneling & Planar Region Extractor (#5170, #5166, #5165, #5247)**: Hardened semantic TNP heal, CRDT cycle detection, null guards, contact-sweep anti-tunneling, undriven couplers, and planar region extraction.

## [0.5.92] - 2026-12-23

### Performance
- **3.5× Faster `@barocss/cad-model` Type-Check (#5201, #5244)**: Eliminated quadratic `ModelNode` union narrowing in TypeScript type-checking.

### Fixed
- **Sheet Springback, IGES/ECAD, NURBS, CAM/Mold/Ergonomics & Assembly Kinematics (#5202, #5214–#5216, #5227–#5230, #5240–#5241)**: Resolved Wave 53/72A/73A/74A core kernel, sheet-metal springback/obround, frame perf, 3D ball-joint closed loops, half-turn IK sign flip, and unilateral joint-limit defects.

## [0.5.91] - 2026-12-23

### Performance & Fixed
- **Conforming SubD Strips, Exact Cylinder+Torus Pocket Loops & Curved Arrangement Outer Cycle (#5096, #5097, #5151, #5154, #5156, #5157)**: Enforced `O(F)` T-junction-free regular strips in `convertSubdToMinimalNurbsBrep`, added exact analytic cylinder+torus pocket loops and structured sweep-fillet refusals, and fixed unique outer negative cycle handling in `curved-arrangement`.

## [0.5.90] - 2026-12-23

### Performance
- **P1 `rematchNames` Two-Phase Monotonic Prefix Evaluation (#5098, #5149)**: Eliminated single-slot `prev <-> next` cache ping-pong by evaluating unique `prev` prefixes monotonically before marching `next` prefixes, paired with longest-prefix seed matching (`matchingPrefixNodeCount`) in `evaluate.ts` (`61 -> 10` warm-prev feature rebuilds, `2.50 ms` warm repeat) + 2 native AnTT theorems (`106` admitted / `56` theorems).

### Fixed
- **Wide-Arc Cam-Follower Friction & Rocker Equilibrium (#5133, #5144)**: Fixed wide-arc (>338.8 deg) cam lobe inversion, 3D flat/rocker-arm friction & moment equilibrium, and warm-bracket push sweep latency.
- **Involute Gear Couplings & 3D Backlash Contact (#5134, #5146)**: Preserved involute gear couplings under explicit gear mates (eliminating 288s sweep stall) and resolved 3D tooth-flank backlash contact stops.
- **Multi-Loop Flexible Sub-Assemblies (#5135, #5147)**: Added multi-loop flexible sub-assembly & off-loop gear-coupled closed-loop kinematics, extracting pure `robot/loop-core.ts` with zero runtime SCC regression.

## [0.5.89] - 2026-12-23

### Added
- **Direct `Brep` IGES Export (#5105, #5142)**: Extended `exportIGES` to accept direct `Brep` and `readonly Brep[]` inputs alongside legacy `version: 0` models (emitting millimetre IGES 5.3 Type `144`/`128`/`142`/`102`/`126` entities) with face-label deduplication in `importGeneralIGESAsBrep` for strict round-trip validity.

### Fixed
- **Tolerant Sewing & Gap Tightening (#5128, #5141)**: Aligned `sewBreps` gap multiplier `2.0x -> 1.15x` and tightened oversized vertex/edge tolerances in `healTolerantBrep` so `0.03–0.04 mm` gaps pass strict `0.05 mm` `checkBrep`.
- **OBJ Inline Comments (#5129, #5141)**: Stripped trailing inline `#` comments on OBJ `v`/`f` lines in `readObj` and validated vertex token count/finiteness.
- **Structured Input Guards (#5130, #5141)**: Added up-front structured `INPUT` refusal validation in `revolveProfile`, `revolveSweepProfile`, `build3mfModelXml`, and `build3mfPackageFiles`.
- **Sheet-Metal Closed Duct Cycle Refusal (#5127, #5142)**: Refused unseamed closed tubular ducts (`seamGap: 0`) in `flatPattern` with `NOT_A_SHEET` and added structured `INPUT` guards for missing `curvesA`/`curvesB` in `buildSheetLoftedFlange`.
- **P1 Fillet Regression Lock (#5132, #5141)**: Verified `cyl − sphere ∪ cone − circ_pat` + `filletEdgesResilient` passes strict `checkBrep` with zero `STITCH_SAME_SENSE_EDGE`.

## [0.5.88] - 2026-12-23

### Fixed
- **P1 Adaptive Gauss-Kronrod G7-K15 Quadrature (#5121, #5138)**: Replaced fixed 16-panel GL8 quadrature in `curved-arrangement-primitives.ts` with adaptive G7-K15 quadrature so near-pole azimuth spikes on spheres/cones never flip Green-area sign or discard pole-cap regions.
- **P1 Transverse Acute-Corner Cuts & Micro-Spur Pruning (#5115, #5123, #5138, #5139)**: Preserved strictly-interior transverse corner cuts in `analytic-boolean.ts` (`isTransverseCornerCut`) and pruned collapsed 2-edge self-canceling micro-spurs prior to edge-use counting in `boolean-stitch.ts` (fixing unrotated `revolveProfile` chains and `filletEdgesResilient` on `cyl ∪ rot(torus) ∪ rot(revolve)`).
- **P1 Strict SSI Patch Hit (#5122, #5139)**: Replaced loose `1%` `nearBox` excursion in `surface-intersection.ts` (`chainCurve`) with strict `inPatch` + `validHit` (`|A(pa) - B(pb)| <= fitTol`), slashing `seed=25670` max edge-surface gap from `3.70e-3 mm` to `5.51e-7 mm`.
- **P1 Open-Edge T-Junction Split (#5124, #5139)**: Added targeted open-edge T-junction split pass in `boolean-stitch.ts` (`stitchWith`) for sphere-seam vertices landing within `curveSnapTol` of opposing open edges.

## [0.5.87] - 2026-12-23

### Fixed
- **P1 B-Rep Healing & Sewing (#5125, #5136)**: Coalesced connected open shells/bodies during `stitchOpenBoundaryGapsPass` and normalized newly closed shells with negative signed volume to outward `+V` orientation.
- **P1 STEP Analytic Round-Trip & Wrap Emboss (#5126, #5136)**: Recovered analytic cone/cylinder/sphere/torus descriptors on rational NURBS surfaces during `importStep` and added cone-fitting fallback in `emboss-wrap` and `surface-emboss-projection`.
- **Default Sweep Axes & API Primitive Face Names (#5094, #5117)**: Derived deterministic orthonormal initial frames when `xAxis`/`yAxis` are omitted in `sweepSolid`/`trySmoothSweepSolid`, and attached persistent `face.name` on `createBoxBrep`/`createCylinderBrep`/`createExtrudedBrep`.

### Performance & Infrastructure
- **Mold Tooling Split (#5100, #5131)**: Eliminated redundant tessellation (3x->1x) and face classification (2x->1x) and ordered planar slider subtraction before part subtraction (1.51x-1.64x faster).
- **CI Caching & Affected Filtering (#5120)**: Stripped `version` from library build cache hashes, restored read-only build cache in test jobs, and filtered PR test suites to affected packages.
- **Native AnTT Formal Proofs (#5136)**: Expanded `BooleanStitchAndCurvature.antt` with 4 machine-checked shell coalescing & outward orientation theorems (`103` admitted declarations, `54` required theorems, `0` axioms/holes).

## [0.5.86] - 2026-12-23

### Performance
- **62× Fewer Faces & 4.70× Faster Helical Boolean via NURBS-Skinned Circular Twist Sweep** (#5101, #5118): Skinned circular `buildTwistLawSweepSolid` profiles into 4 exact rational quadratic × cubic NURBS lateral faces + 2 planar caps (`374 → 6` faces/start), cutting 3-start helical shaft Boolean union from `882 → 31` faces (`8,404 ms → 1,790 ms`) and difference from `507 → 27` faces (`3,562 ms → 1,485 ms`).

### Fixed
- **`perFaceShell` Unnamed Direct B-Rep Support** (#5104, #5118): Added `face.name ?? face.id` fallback across all 5 `perFaceShell` routes, `groupLogicalFaces`, and `measureFaceWallThicknesses` so solids from `createBoxBrep`, `createCylinderBrep`, and `createExtrudedBrep` shell cleanly.

### Testing
- **22-Occurrence Coupled Multi-Mechanism & 4-Bar Workcell Torture Suite** (#5108, #5112): Added comprehensive robotic workcell torture suite.

## [0.5.85] - 2026-12-23

### Added
- **Native AnTT Core Verification Expansion** (#5095): Expanded `packages/barocss-cad/specs/antt` to 8 modules, 97 declarations admitted, and 50 required theorems (0 rejected, 0 holes, 0 axioms) covering SubD Catmull-Clark Euler & strip-merging, CRDT HLC LWW & TNP split rebinding, and Drawing HLR bounded cache.

### Fixed
- **Cylinder Seam Graze Bisection** (#5110, #5113): Enabled shallow chord-graze bisection for cylindrical faces in `boolean-intersections.ts` so cylinder-torus union/difference/intersection across seam grazes (`seed=22647`) stitch strictly valid with `1.04e-8 mm³` volume parity.
- **Fillet Input Validation** (#5102, #5113): Rejected malformed `options.radii` and non-string/empty `edgeNames` up front with structured `BrepError` (`INPUT` / `INVALID_INPUT`) across `finishBrepEdges`, `filletEdgesConicRho`, `filletEdgesChordWidth`, and `filletSetbackVertexBlend`.
- **Robot Coupled Mimic & SI Jacobian Scaling** (#5106, #5109, #5107, #5111): Fixed SI unit scaling, multi-hop mimic propagation, and off-path sibling mimic leaders across dynamics, RNEA, `checkDesign`, URDF/SDF/USD FK, `solveIk`, and `workspaceMap`.

## [0.5.84] - 2026-12-23

### Performance
- **5.39× Faster SubD-to-NURBS Conversion** (#5089, #5091): Pre-validated zero-alloc `PreparedSurfaceEval` (`surfaceEvaluatorInto`/`surfaceD1Into`), shared per-batch continuity indexing, and O(1) strip-neighbor lookup cut `cube_384f` from `12,011 ms → 2,226 ms` (5.39×), `torus_384f` from `12,224 ms → 2,374 ms` (5.15×), and `cube_96f` from `2,926 ms → 696 ms` (4.20×).

### Fixed
- **Revolved Cone-Rim Fillet `STITCH_OPEN_EDGE` Fix** (#5090, #5091): Relaxed planar-annulus and cylindrical-wall classification threshold in `brep/revolve.ts` from `1e-12` to `1e-8 * Math.max(1, ...)` so sub-nanoradian axis drift no longer triggers degenerate cones and SSI fragmentation (`seed=22151` now completes in `1,297 ms` with strict B-Rep validity).

## [0.5.83] - 2026-12-23

### Fixed
- **CRDT Topological Split Rebinding & Cross-Feature Geometric Invariant Reconciliation** (#5002, #5087): Added deterministic post-merge `reconcileMergedFeatureGraph`, `resolveReviewPinWithLineage`, `reconcileFeatureGraphWithBrep`, and `resolveReviewPinWithBrepLineage` so concurrent CRDT merges preserve commutativity while detecting dangling deleted/missing upstream refs, rebinding unambiguous TNP splits, flagging ambiguous splits with candidate IDs, and validating cross-feature dimensional bounds and `checkBrep(..., { strict: true })`.

## [0.5.82] - 2026-12-23

### Performance
- **4.75× Faster Multi-Part Assembly Drawing & HLR Projection** (#5044, #5085): Cut 19-part `engine-1cyl` A3 assembly drawing generation from `32,643 ms → 6,878 ms` (`drawing()` `17,452 ms → 232 ms`, 75.2× faster) with 100% byte-identical SVG/PDF/DXF output via on-demand view projection, bounded per-view HLR LRU cache, unified B-Rep/placement memoization (`PART_SNAPSHOT_CACHE_LIMIT = 64`), and allocation-free HLR hot-loop precomputation.

## [0.5.81] - 2026-12-23

### Added
- **Oblique Blind-Drill Holes, 3D-Axis Circular & Vector Linear Patterns, Associative Mirror** (#5022): Tilted and non-+Z blind-drill holes, X/Y & arbitrary 3D-axis circular patterns, vector linear patterns, and associative mirror across planes/faces.
- **Native AnTT Machine-Checked Verification Expansion** (#5083): Expanded `packages/barocss-cad/specs/antt` to 7 modules, 76 admitted declarations, and 36 required theorems (0 rejected, 0 holes, 0 axioms) covering `revolveProfile`, `generalShell` open-face genus preservation & G1 smooth open-boundary stop, and Feature DAG lineage acyclicity / pattern count conservation.

## [0.5.80] - 2026-12-23

- **GPU Assembly Scene Performance (#5066)**: Added zero-object `AssemblySceneRenderer.setPackedBatches` and strided culling arena in `@barocss/gpu` for 210k+ part assemblies.
- **Robotics & Assembly Contact Fixes (#5068/#5072, #5069/#5073, #5070/#5079)**: Inherited seed declared contact on patterned and mirrored occurrences in `checkAssembly`, dynamically sized IK Jacobian scratch buffers for 7+ DOF redundant chains and exported IK from `@barocss/cad-model/robot`, and added 9-DOF industrial robot workcell FK/IK/RNEA dynamics integration suite.
- **Fillet/Chamfer Tangent Propagation & Bottleneck Diagnostics (#5024)**: Added tangent propagation field schema and bottleneck edge diagnostics in `@barocss/cad-model`.

## [0.5.79] - 2026-12-22

- **Raised-Boss Additive Feature Pattern Core (barocss/cad-studio#1211)**: Generalized `cutSource` and unplaced solid lineage (`union.left` / `intersect.left`) for `linear`, `rectangular`, and `circular` feature patterns (X/Y/Z axes) across earlier `union` raised bosses and `patternSteps`-bearing detail features (including `profile-relief`), and exported `isEarlierFeaturePatternSource`, `resolvePickedFeaturePatternSource`, and `resolveFeaturePatternSourceFromNames` for 3D boss-face/edge picking.
- **Smooth-Open-Plane Shell Slab Overhang Fix (`general-shell.ts`, `shell-resilient.ts`)**: Treated G1 smooth edges adjacent to open planar faces as stop boundaries and boundary supports in `analyzeCurvatureCollapse`, fixing crescent-cutout top-face overhang on filleted holed solids (`genus=1`, exact wall volume `8141.31 mm³`).

## [0.5.78] - 2026-12-22

- **Core Performance (#5076, #5040)**: Achieved 43.6x–59x speedup on `shellSolidResilient` / `intersectPatches` (`26,204 ms -> 601 ms` closed / `441 ms` open) by validating surfaces once per patch, fusing point+normal evaluation, and reusing quadrant corner samples (#5076); reduced chained `booleanAnalytic` / `brep-lineage` runtime by 23%–28.8% (`fingerprintBrep` `6.6% -> 1.9%` CPU) via lazy centroids/bboxes, 8-sample curve `WeakMap`, and 96-bit packed `DigestHasher` keys (#5040).
- **Core B-Rep Revolve, Boolean & STEP Fixes (#5058, #5059, #5061, #5062, #5063, #5065, #5075)**: Hardened `checkSimple` against 180° foldbacks and figure-8 pinch vertices (#5061, #5062), replaced heuristic `revolveOuterProfile` orientation with exact analytical frame orientation for crossed-control-polygon cubic Bézier arches (#5063), added closed-form cone-plane conic `θ` roots (#5058), fixed `joinPieces` wrap-around interval absorption (#5065), verified #5059, and fixed `decodeStepPart21String` `''` / `\\\\` unescaping (#5075).

## [0.5.77] - 2026-12-22

- **Core B-Rep Boolean, Fillet, Surface Intersection & Enclosure Fixes (#5033, #5042, #5045, #5046, #5049, #5050, #5051, #5052, #5053, #5054, #5055)**: Fixed `clipTool` mod-2π seam dedup (#5042), `curve2` cylinder wrap & mergeTol (#5045), `intersectPatches` tangent turning-angle step-halving (#5046/#5050/#5051/#5055) & Hermite domain-wall excursion detection (#5049), `tabulated()` C0 knot subdivision (#5033, 385x tighter edge-surface gap), `measureWallThickness` normal normalization (#5052), acute rolling-ball apex unfolding & consistent `loftTool` orientation (#5053), and boundary-curve grazing intersection fallback (#5054).
- **Machine-Checked Native AnTT Specs**: Verified all 6 AnTT modules (53 declarations admitted, 0 rejected, 0 holes, 0 axioms) with native `antt`, adding `BooleanStitchAndCurvature.antt` and 27-neighbor / manifold stitch differential checks.

## [0.5.76] - 2026-12-22

- **Core B-Rep Boolean, Shell & Tessellation P1 Fixes (#5032, #5034, #5035, #5036, #5037, #5038, #5039)**: Fixed `generalShell` `face.id` openFaces matching (#5035), `cylinderTriangles` UV hole wrap (#5037), asymmetric-chord boolean crossing (#5032/#5038), exact curved AABB in `analytic-boolean` (#5034), analytic curved ring containment & hole crossing-chord split (#5039), and early cylinder-cylinder curvature feasibility refusal (#5036, 175s -> 195ms).

## [0.5.75] - 2026-12-22

### Added
- **cad-model**: Added associative 3D-to-2D sketch `Project` & `Intersect` reference bindings (`SketchProjectedRef`), automatic parametric re-projection during `evaluateDoc`, broken-link diagnostics (`inspectSketchProjections`), and `breakSketchProjectionLink` (#5029).

## [0.5.74] - 2026-12-22

### Added
- **cad-model**: Wired auto-tangent plane placement (`resolveHoleSupportPlane`) into `hole` command for direct radial drilling on cylindrical, spherical, conical, and freeform faces (#5027).
- **cad / cad-model**: Added `circular-feature-pattern` kernel evaluator and parametric command/AST for patterning holes, slots, pockets, and bosses around any axis and pivot (#5027).

## [0.5.73] - 2026-12-22

### Fixed
- **blend/edge-finish**: Handled `clipTool` cylinder/cone/sphere end-pinch `StitchIncidenceError` (`NON_MANIFOLD_TANGENT_CONTACT`) with deterministic perturbation retry and direct fallback (#5017, #5025).

### Added
- **cad-model**: Enabled simultaneous multi-region `Extrude` & `Revolve` (`new`, `join`, `cut`, `intersect`) from a single master sketch in one atomic feature node (#5025).

## [0.5.72] - 2026-12-22

### Interactive Preview Performance
- **Preview Sync-Eval Bypass & Topology/MeshWire Caching** (#5020): Added `Ctx.preview` bypass so `combine()` and `verifyHole()` skip main-thread synchronous `evaluateDoc()` during live preview (retaining full validation on commit), cached `topologyOf(o.brep)` in `previewBodyOf()`, and preserved `MeshWire` slot caches across transient preview errors.

## [0.5.71] - 2026-12-22

### B-Rep Blend & Topological Naming Fixes
- **Partial-Revolve Conical Frustum Cap-Edge Fillet** (#5018, closes #5015): Added `subCurve3` and `onSurfaceSpan` clipping for bounded NURBS faces in `boolean-intersections.ts` so partial-revolve cap-edge fillets succeed cleanly with strict-valid 2-manifold B-Reps.
- **Rolling-Ball Sheet Knot-Domain Hardening** (#5018, closes #5012): Hardened `wrap`, `clampDomain`, `sheetD1Into`, `invertOn`, and `solveStation` against non-finite parameters and IEEE-754 boundary rounding.
- **Area-Weighted Face Centroid & Curved Face Area** (#5018, closes #5016, #5011): Upgraded `fingerprintBrep` to exact Signed Green's Theorem / arc-length centroids and `captureSemanticEntitySignature` to exact facet/single-face tessellated areas.

## [0.5.70] - 2026-12-22

### B-Rep, Projection & Mesh-to-CAD Fixes
- **Multi-Ring Planar Face Crossing-Chord Repair** (#5013, closes #5010): Added `matchesMultiRingPolygonBoundary` and enabled `requestMultiRingCrossingChordSplits` for hole-containing planar faces during tessellation/filleting, plus distinct cylindrical triangulation error messages.
- **Slanted Orthogonal Stepped Section Views** (#5013, closes #5009): Removed cardinal-axis snapping in `createSteppedSectionView` so rotated orthogonal stepped paths generate accurate `cutSolids` and hatches, while non-orthogonal bends throw `STEPPED_SECTION_NON_ORTHOGONAL_PATH`.
- **Disjoint Intersection Empty B-Rep Contract** (#5013, closes #5007): Added `EMPTY_RESULT` error reason and `allowEmpty` option to `checkBrep`, `brepMassProperties`, and `booleanAnalytic`.
- **Bounded Noisy STL-to-STEP Pre-Repair** (#5013, closes #5003): Added localized bounded self-intersection repair in `preprocessMesh` / `convertMeshToCad` so `0.05 mm` scan-noisy STLs reconstruct cleanly while deeply self-intersecting meshes still refuse with `SELF_INTERSECTING_MESH`.

## [0.5.69] - 2026-12-22

### Mesh Decimation Quality
- **Crease & Circular Hole-Rim QEM Protection** (#5006): Tightened default crease feature angle to `30°`, weighted perpendicular crease plane quadrics by `edgeLen²`, and added curved crease rim curvature protection so small circular bolt holes stay round during decimation.
- **Triangle Sliver Rejection & Coplanar Delaunay Edge-Flip** (#5006): Added shape-quality guard `q = 4√3·A / (a² + b² + c²)` in `flipFree()` and a 4-sweep coplanar convex-quad Delaunay edge-flip post-pass (NEMA-17 bracket at `ratio: 0.5`: overall `minQ` 41×, top-face `minQ` 6.4×, watertight 2-manifold).

## [0.5.68] - 2026-12-21

### Fixed
- **`@barocss/cad` (`solid-mass.ts`, `surface-diagnostics.ts`)**: Replaced degree-only curvature checks with `!planar(f.surface)` in `brepMassProperties`/`brepSurfaceArea` and gated `inferSurfaceKind` `'plane'` on `planar(face.surface) !== null`, restoring machine-precision chiral volume parity (`<= 1e-9`) on non-planar degree 1×1 bilinear saddle patches (#4998, #5001).
- **`@barocss/cad` (`derivatives.ts`, `sketch-3d-solver.ts`, `variable-helix-twist-sweep.ts`)**: Promoted `nudgeOffSingularInteriorKnot` to `core/derivatives.ts` and guarded `evaluateSurfaceD1`/`evaluateSurfaceD2` in `buildCurveOnFace3D` (UV & geodesic) and `guide-surface` sweep so interior rational multi-knots (`u = 0.5`) never throw `DERIVATIVE` (#4999, #5004).
- **`@barocss/cad` (`variable-helix-twist-sweep.ts`)**: Added closed-spine scale periodicity validation (`startScale === endScale`) and cyclic rotational-symmetry vertex shift matching (`sweepFindClosedTwistShift`) for 180°/90° Möbius closed-spine twist sweeps (#5000, #5004).

## [0.5.67] - 2026-12-21

### Fixed
- **`@barocss/cad-projection` (`section-views.ts`)**: Separated `loops: outerLoops` from `holes: holeLoops` in `sv_extractCutPlaneHatches` so downstream DXF/PDF/SVG/Canvas hatch exporters no longer duplicate inner hole loops and cancel them under even-odd parity (#4992, #4995).
- **`@barocss/cad` (`brep-enclosing-bounds.ts`)**: Removed `0.05 * maxBoundSeg` outward UV filter bloat in `buildUvFilter`, upgraded UV overlap checks to exact 2D SAT, and added rational Bézier monotonicity pruning with geometric G¹ check for trimmed faces — eliminating `+0.808 mm` trimmed-torus STEP round-trip BBox leakage (#4993, #4995).
- **`@barocss/cad` (`sweep-solid.ts`)**: Added closed-loop 3D spherical holonomy twist reconciliation along cumulative arc length in `sweepSolidWithCorners`, eliminating straight-span pinch and self-touching hollow shells (#4989, #4995).
- **`@barocss/cad` (`surface-intersection.ts`)**: Extended `chainCurve` adaptive Hermite midpoint subdivision into low-`|nA × nB|` saddle regions (`1e-3 < cl <= 0.05`), cutting torus inner-equator saddle SSI edge-surface gap from `5.48e-5 mm` to `5.71e-8 mm` (#4994, #4995).
- **`@barocss/cad` (`iges-general-import.ts`)**: Added `initialFaceSenseForOuterLoop`, Möbius coedge propagation (`orientComponentMobius`), and closed-shell positive-volume orientation so mixed-UV and all-inward-UV IGES solids import as strictly valid positive-volume B-Reps (#4990, #4996).
- **`@barocss/cad` (`dxf-writer.ts`, `dxf-import.ts`)**: Enabled finite non-zero `scale`/`scaleY` (including negative mirror scales) in `writeDxf` and implemented exact affine conjugate-diameter conversion across `CIRCLE`, `ARC`, `LWPOLYLINE` bulges, and `ELLIPSE` in `dxf-import.ts` (#4991, #4996).

## [0.5.66] - 2026-12-21

### Fixed
- **`@barocss/cad` (`analytic-boolean.ts`)**: Extended `checkVertsAgainstPlanes` with a Liang-Barsky 1D interval slab clip on boundary segments against planar face AABBs so cylinder seam edges spanning shorter planar tool faces trigger the tightened micro-gap retry cleanly without `StitchIncidenceError` across `delta in [0, 1e-4]` (#4986, #4987).
- **`@barocss/cad-projection` (`dxf.ts`)**: Converted circular arc angles from radians to degrees (`* 180 / Math.PI`) before writing DXF `ARC` group codes `50`/`51` in `projectedCurveToDxfEntities` and `sa_appendShopAnnotationsDxf` (#4985, #4987).
- **`@barocss/cad-model` (`directHistoryBridge.ts`)**: Fixed `promoteDirectEditToParameter` for single-face `offset-face` edits to upgrade to schema-valid `transform-face(mode: 'translate')` along the face outward unit normal scaled by `{ parameter }` (#4987).

## [0.5.65] - 2026-12-21

### Highlights — `mergeBreps` Topology ID Isolation & `WeakMap` Cache Safety, Trimmed-Loop TopoKey v3 Semantic TNP Healing, Adaptive Focal-Sheet NURBS Shell Fold Guard & Pratt Algebraic Fillet Arc Fit (`#4942`, `#4825`, `#4983`)
- **Multi-Tool Boolean `mergeBreps` Topology & Cache Isolation (`@barocss/cad`)**:
  - **Automatic Colliding Topology Re-Namespacing & Fresh `BrepFace` Records (`#4942`, `#4983`)**: Upgraded `mergeBreps` (`brep-build-internal.ts`) to detect colliding body/shell/face/loop/coedge/edge/vertex IDs across unprefixed inputs (such as multiple `brepFromPrismatic` tools on `+X`/`-X`/`+Y`/`-Y`/`-Z` and oblique planes), re-namespace colliding topological IDs while preserving semantic `.name` labels verbatim, and allocate fresh `BrepFace` objects so `WeakMap` caches (`frozenFaceCache`) never alias across merged batch and sequential Boolean evaluations.
- **TopoKey v3 Trimmed-Loop Semantic TNP Healing (`@barocss/cad`)**:
  - **Signed Green's Theorem Trimmed-Loop Centroids, Pick-Point Island Disambiguation & Coupled Belief Propagation (`#4825`, `#4983`)**: Upgraded `estimateFaceAreaAndCentroid` (`semantic-tnp-heal.ts`) from untrimmed NURBS midpoint evaluation to exact trimmed-loop Signed Green's Theorem area/centroid (`outer +`, `inner -`), added optional `pickPoint` / `relativePickPoint` island containment scoring, prevented false name-collision `'exact-match'` hijacking after upstream vertex insertions unless the name-matched entity is also the #1 geometric winner, replaced the discontinuous `15°` normal cliff with a C0-continuous draft ramp (`15°..32°`), and upgraded `healBrokenSemanticReferencesBatch` with 2-round coupled topological incidence belief propagation (`face-adj-face`, `edge ∈ ∂face`).
- **Adaptive Focal-Sheet NURBS Shell Feasibility & Pratt Fillet Circle Fit (`@barocss/cad`)**:
  - **Off-Grid Freeform NURBS Swallowtail Fold Detection & Unbiased Partial-Arc Fit (`#4942`, `#4983`)**: Replaced fixed `7×7` UV sampling in `analyzeShellFeasibility` and `approximateOffsetSurface` (`shell-offset-analysis.ts`) with knot-span-aware multi-start adaptive principal-curvature search (`60/60` off-grid curvature ridges caught), and upgraded `fitCircle2D` (`mesh-to-cad-segmentation.ts`) to Pratt algebraic circle initialization with Gauss-Newton polish for unbiased `90°` G1-tangent cylindrical fillet recognition.

## [0.5.64] - 2026-12-21

### Highlights — Drawing Section Auto-Dimension Attribution & Scale Relayout, Contrast-Pair Checker Qualification & FEA/Interference/Clearance Freshness Fingerprinting (`#4942`, `#4969`, `#4970`, `#4980`)
- **2D Drawing Section Auto-Dimension, Scale Preservation, Relayout & View-Crossing Diagnostics (`@barocss/cad-model/drawing`)**:
  - **Section Cut Attribution & ISO 128-24 Center-Line Clearance (`#4980`)**: Added `sectionCutLevels` and updated `planAutoDimensions` so interior straight `SECTION_CUT` edges are attributed directly to placed section views (`section:A`) without duplicating levels on orthographic views sharing the 3D axis, widened cutting-plane dimension clearance beyond the `5 mm` inward thick end tick (`+ 6.5 mm`), and split `pen: 'center'` cutting-plane lines around `avoidGroups` dimension text boxes so `40×40×24` shelled parts keep `1:2` / `1:1` scale instead of shrinking to `1:5`.
  - **Scale-Change Relayout & Dimension Bar View-Crossing Check (`#4980`)**: Exported `relayoutAutoDimensionsForScale` to rescale `d.auto` dimension offsets proportionally (`prevScale / nextScale`) across `Custom` <-> `Auto` scale changes, propagated `section:*` room needs through `views.ts` and `layout.ts`, and added `barCrossesView` in `drawingIssues` to flag `TEXT_OVER_LINES` whenever a dimension bar crosses another view's placement box or slices across visible interior lines in its own view.
- **Contrast-Pair Checker Qualification (`@barocss/cad`)**:
  - **Known-Good / Known-Bad Qualification & Readiness Gating (`#4969`, `#4980`)**: Added `CHECKER_QUALIFICATION_STATUSES` (`'qualified' | 'unqualified' | 'qualification_failed'`), `CheckerContrastPair`, `CheckerQualificationRecord`, `qualifyCheckerWithContrastPair`, `evaluateQualifiedReadiness`, and optional `requiredQualificationCheckIds` / `qualifications` integration in `buildEvidenceReport`, catching false-clear (`knownBad -> PASS`) and unbound/unobserved (`NOT_RUN` / unobserved `PASS`) checkers, invalidating records on `checkerVersion` changes, and excluding unqualified/failed-qualification `PASS` entries from `qualifiedPassCount` and `effectiveReadinessPassed`.
- **Freshness Scope Expansion for FEA, Interference & Clearance (`@barocss/cad-model`, `@barocss/cad-cli`)**:
  - **Simulation & Pose Input Digests, Stamped Producers & Strict CLI/MCP Invalidation (`#4970`, `#4980`)**: Extended `ResultKind` (`'fea' | 'interference' | 'clearance'`) and `InputName` (`'simulation' | 'pose'`), added `simulationInput` (excluding visual-only `displayField`), `poseInput` (with `poseOverride` support and excluding visual-only `ghost`/`opacity`), synchronous `inputFreshnessOf`, and stamped producers (`feaResult`, `interferenceResult`, `clearanceResult`) exported via `@barocss/cad-model/app`, and extended CLI/MCP `ANALYSIS_KINDS` (`interference`, `clearance`) stale invalidation.

## [0.5.63] - 2026-12-21

### Highlights — AnTT Formal B-Rep Conformance Gate, Zero-Browser 3D Studio PBR Preview & Turntable Export, Unbound Assembly `NOT_RUN` Refusal & Lockstep Release CI Fast-Path (`#4942`, `#4965`, `#4968`, `#4976`, `#4977`, `#4978`)
- **Formal B-Rep Specification & Differential Conformance Gate (`@barocss/cad`)**:
  - **AnTT Formal Topology/Manifold/Analytic Invariants (`#4942`, `#4976`)**: Added formal executable B-Rep topological, manifold, and analytic surface/curve conformance specifications (`docs/specs/antt/`) and wired continuous differential conformance suites into CI.
- **Zero-Browser 3D Studio PBR Preview & 360-Degree Turntable Export (`@barocss/cad-projection`, `@barocss/cad-cli`)**:
  - **Pure Software Studio PBR Rasterizer & CLI Export (`#4977`)**: Added `renderStudioPreviewPng` and `renderStudioTurntableSheetPng` (`@barocss/cad-projection`) with 3-point studio lighting, Schlick GGX PBR shading, soft contact ground shadow, and anti-aliased feature silhouettes, exposed via `barocss-cad export --format png|turntable` (`--preset`, `--frames`, `--columns`, `--width`, `--height`).
- **Assembly Interference & Kinematic Reach Integrity (`@barocss/cad-cli`)**:
  - **Unbound Probe Refusal, 3-State `PASS | FAIL | NOT_RUN` & Real B-Rep Evaluator Binding (`#4965`, `#4978`)**: Refused unbound `assembly_check_interference` (`ASSEMBLY_GEOMETRY_EVALUATOR_UNBOUND`) and `assembly_joint_reach` (`ASSEMBLY_KINEMATIC_EVALUATOR_UNBOUND`) calls with `details.status: 'NOT_RUN'` (`gap: 'cannot_measure'`), enforced 3-state `'PASS' | 'FAIL' | 'NOT_RUN'` verdicts across interference and reach reports, and bound real `@barocss/cad/assembly` B-Rep evaluation (`createBrepAssemblyRobotToolDeps`, `createStudioDocAssemblyRobotSession`) plus `barocss-cad assembly <subcommand>`.
- **CI Release Fast-Path (`barocss/cad`)**:
  - **Pure Lockstep Release-Bump CI Fast-Path (`#4968`)**: Added `isPureLockstepReleaseDiff` in `scripts/ci-affected.mjs` and a dedicated `release-check` job in `cad-ci.yml` so pure lockstep version-bump PRs validate manifests, constants, release-pack exports, and `CHANGELOG.md` in ~15 seconds without re-running full library builds or test matrices.

## [0.5.62] - 2026-12-21

### Highlights — Multi-Body Boolean Self-Touch Invariance, Micro-Gap & Skew-Cylinder Neck Scaling & Native 16-Kind `UnifiedMateKind` SE(3) Solver (`#4942`, `#4966`)
- **B-Rep Boolean Boundary & Cache Hardening (`@barocss/cad`)**:
  - **Per-Shell/Per-Body Untouched Self-Touch Check (`#4942`, `#4966`)**: Replaced global cross-body `untouchedSelfTouch` in `boolean-stitch-self-touch.ts` with `untouchedBooleanSelfTouchIssue`, restoring strict validity across multi-body, `nonManifold: 'split'`, and point/line-tangent boolean solids.
  - **In-Place `FacetPatch` Mutation `checkBrep` Cache Invalidation (`#4942`, `#4966`)**: Hashed typed `positions` and `indices` directly into `surfaceHasher` in `brep-check-cache.ts` so in-place `FacetPatch` edits immediately invalidate cached validation results.
  - **Tiered Micro-Gap Retry, Skew-Cylinder Neck Scaling & Disjoint Tolerant Intersection (`#4942`, `#4966`)**: Tiered `tryTightenedMicroGapRetry` (`1e-9` floor before `1e-11`), added `sqrt(2 * rMin * radGap / sinAx)` turnaround neck scaling for skew/perpendicular cylinder micro-offsets, recovered `1 um` cylinder-lens intersections, accepted empty `0`-volume disjoint `booleanTolerant(..., 'intersection')` outputs, and guarded `draft` non-planar refusal on `allResolved` so unknown faces report `REFERENCE`.
- **Native 16-Kind `UnifiedMateKind` SE(3) Solver & Lossless `UnifiedAssemblyGraph` IR (`@barocss/cad/assembly`)**:
  - **First-Class 16-Kind Assembly Mate Specs & Exact DOFs (`#4942`, `#4966`)**: Added native specs, `SE(3)` Lie-algebra compilation (`point-on-plane`, `line-distance`), BFS pose seeding, and geometric residual evaluation for all 16 canonical `UnifiedMateKind`s (`coincident`, `concentric`, `distance`, `angle`, `tangent`, `lock`, `cam`, `fastened`, `ball`, `universal`, `cylindrical`, `path`, `slot`, `gear`, `rack-pinion`, `screw`) with exact DOFs (`ball` = 3, `universal` = 2, `cylindrical` = 2, `angle` = 5, surface-aware `tangent` = 3/4/5, `lock`/`fastened` = 0, `slot`/`path`/`screw` = 1) and lossless `buildUnifiedAssemblyGraph` / `partitionAssemblyComponents` part-edge resolution.

## [0.5.61] - 2026-12-21

### Highlights — Co-Oriented $G^1$ Seam Pinch Guard, Planar Wall `Draft` Fallback & Sub-ULP NURBS Interval Restriction (`#4942`, `#4963`)
- **B-Rep Pinch Diagnostics, Face-Finish `Draft` & 2D NURBS Interval Splitting (`@barocss/cad`)**:
  - **Co-Oriented $G^1$ Carrier Seam Exclusion in Strict Pinch Check (`#4942`, `#4963`)**: Removed the mixed planar/curved `gPlanar !== fPlanar` exclusion guard in `brep-check-pinch.ts` while retaining `dot(nf, ng) > 1 - 1e-3`, so co-oriented $G^1$ convex fillet seams (`180 deg` solid dihedral) grazing transverse hole rims (`90 deg` solid wedge) pass `checkBrep({ strict: true })` without false `NON_MANIFOLD_TANGENT_CONTACT` refusals while genuine zero-thickness knife edges and internal tangent cavities still refuse.
  - **Planar Wall `Draft` Fallback Adjacent to $G^1$ Tangent Corner Cylinders (`#4942`, `#4963`)**: Caught `DRAFT_INVALID_CHAIN_TRANSITION` from `draftTangentCurvedWallGroup` inside the `allPlanar === true` branch of `part-face-finish.ts` so single/group planar wall Draft adjacent to rounded-corner cylinders falls back cleanly to analytic `draftWedge` + `booleanAnalytic`, while partial curved tangent-chain Draft (`!allPlanar`) continues to refuse with `DRAFT_INVALID_CHAIN_TRANSITION`.
  - **Sub-ULP NURBS Knot Snapping & Original-Domain Interval Restriction (`#4942`, `#4963`)**: Snapped `splitNurbs2At` split parameters within `1e-12 * (dom1 - dom0)` to existing interior knots with unified exact multiplicity lookup and performed two-sided `restrictNurbs2Interval` splits in original knot coordinates before final `[0, 1]` normalization, eliminating `Endpoint multiplicity must equal degree + 1` failures on open NURBS curve wall Draft `#6` SSI boundary intersections.

## [0.5.60] - 2026-12-21

### Highlights — Structured MCP & CLI KiCad PCB Lifecycle Tools, Rounded-Rect Top Chamfer B-Rep/Mesh Guard & Joined Boss Feature Ancestry (`#4890`, `#4198`, `#4942`, `#4961`)
- **KiCad PCB Lifecycle Structured MCP & Headless CLI (`@barocss/cad-cli`)**:
  - **`pcb_import` / `pcb_fit_check` / `pcb_revision_diff` MCP Tools & `barocss-cad pcb` CLI (`#4890`, `#4961`)**: Registered `pcb_import`, `pcb_fit_check`, and `pcb_revision_diff` in `STRUCTURED_MCP_TOOLS` (`tools/list` under `toolExposure: 'full'` and `commands --schemas` while keeping `CORE_MCP_TOOL_NAMES` strictly at 10 tools), wired `tools/call` and `barocss-cad pcb <import|fit-check|diff>` with sandboxed file paths (`path`, `docPath`, `fitSpecPath`, `manifestPath`, `currentPath`, `candidatePath`, `out`), multi-level `evaluateStepAssemblyBodies` B-Rep evaluation (`evaluateBodies: true` / `--evaluate`), strict untested-vs-pass isolation (`neverReportedAsPass: true`), and standardized `PCB_*` refusal codes.
- **B-Rep Top Chamfer Hygiene & Model Tree Feature Ancestry (`@barocss/cad-model`)**:
  - **Rounded-Rectangle Extrusion Top Chamfer Regression Guard (`#4198`, `#4961`)**: Added strict manifoldness (`checkBrep(..., { strict: true })`) and zero-fin / zero-inverted-triangle mesh regression coverage across CCW and CW `40x21` `R4` rounded-rectangle `10 mm` extrusions under `1.5 mm` and `2.0 mm` top chamfers (single straight edge, opposite straight edges, single corner arc, and full 8-edge top loop).
  - **Consumed Boolean Branch Traversal in `bodySteps` (`#4961`)**: Updated `bodySteps(nodes, top)` to traverse consumed Boolean solid branches in post-order DFS (excluding `keepTool: true` separate tool solids and compound `made.nodes` inner steps) so joined boss extrusions (`Cylinder 14` -> `Cylinder 18`) appear in the Model Tree feature list and immediately reflect edited labels.

## [0.5.59] - 2026-12-21

### Highlights — Multi-Region Pocket Floor `Extrude`, Cutout-Aware Sheet `Louver`/`Bead` 2D Placement, 256-Target `Sew`, `Draft` Signature Stability & Earlier `Hole` Cut Patterns (`#4942`, `#4959`)
- **Direct Face `Extrude` / `Offset Face` & Sheet-Metal Form Placement (`@barocss/cad-model`)**:
  - **Multi-Region Pocket Floor Direct `Extrude` & `Offset Face` (`#4959`)**: Matched `stripSeamSuffix(face.name ?? '') === display.name` alongside `face.id === display.id` in `nativeExtrudeFace.ts` and `nativeOffsetFace.ts` so split/boolean pocket floor faces with suffixed native lineage (`#1`, `#2`) resolve cleanly without false `BAD_REFERENCE` refusals.
  - **Cutout-Aware 2D Sheet `Louver` & `Bead` Placement + Friendly Overflow Hint (`#4959`)**: Added planar sheet face triangulation 2D `(u, v)` projection and 2D candidate search (`defaultBeadPathOnFace`, `defaultLouverDefaultsOnFace`, including full semicircular capsule end-cap margins and thickness-calibrated bead depth/width on thick converted plates) so default `Louver` and `Bead` placements avoid center holes and opposite edges, and mapped `LOUVER_EXCEEDS_FACE` to concise `FriendlyError` (`title: 'Louver footprint exceeds sheet face'`, `<= 120` chars).
- **Target-Mode `Sew`, `Draft` Lineage Signatures & Earlier `Hole` Cut Patterns (`@barocss/cad`, `@barocss/cad-model`)**:
  - **256-Surface Target-Mode `Sew` Limit (`#4959`)**: Raised `CadPartLimits.sewTargets` and `MAX_SEW_SURFACES` from `64` to `256` so `Unstitch -> Sew` round-trips succeed on multi-arc thickened curved sheet solids (`> 64` faces), and aligned `api-sew.test.mjs` with the `1e-5` zero-gap seam entity tolerance clamp (`#4381`).
  - **`Draft` Pre-Modifier Signature Capture & Upstream `captureSignatures` Guard (`#4959`)**: Enabled `nativeFace = true` on `draft` nodes so half-cylinder `#1`/`#2` draft targets capture pre-draft signatures on creation, and guarded `captureSignatures` against stamping post-modifier body faces onto upstream unsigned nodes during downstream `Split` / `Linear pattern` commits.
  - **Earlier `Hole` Ancestor Source for `Linear` & `Rectangular` Cut Patterns (`#4959`)**: Admitted earlier unsuppressed `hole` / `blind-drill-hole` ancestors on the same solid lineage (when no placing transform intervenes) as `source` in `linear-feature-pattern` and `rectangular-feature-pattern`, and auto-resolved a picked `Hole` cylindrical/floor face on the active body to that feature source even after downstream `Fillet`/`Chamfer`/`Draft` modifiers.

## [0.5.58] - 2026-12-21

### Highlights — Analytic Fillet/Union Cylinder `convertMeshToCad`, External Mesh Check/Repair CLI+MCP & Native `image/png` Vision MCP Blocks (`#4279`, `#4895`, `#4946`, `#4957`)
- **Analytic Mesh-to-B-Rep Reverse Engineering (`@barocss/cad`)**:
  - **Tangent Fillet Wall & Boolean-Union/Pierced Cylinder Recognition (`#4279`, `#4957`)**: Separated tangent `2..4`-triangle flat walls (`patchWidth >= 2.8 * nbWidth` across smooth boundary edges) from curved/freeform quad strips, enforced true axis-line coaxiality in `detectCirclePair`, aligned `computeEdgeTolerance` cap with `checkBrep`'s `scaleMM`, and added axial winding classification (`|sum dPhi| > pi`) plus hole-avoiding seam orientation so `fillet-box`, parallel offset `union-cyl` (`> 180 deg` major arcs), and perpendicular `cross-cyl` Steinmetz loops reconstruct with `unrecTris = 0` and `strict: true` across `spq = 4, 8, 16`.
- **External Mesh Inspection & Repair CLI + Structured MCP + Agent Vision (`@barocss/cad-cli`, `@barocss/cad-model`)**:
  - **`mesh-check` / `mesh-repair` CLI & `mesh_check` / `mesh_repair` MCP Tools (`#4895`, `#4957`)**: Added `checkMeshFile` and `repairMeshFileToPath` supporting `.stl` and `.obj` across `mm|cm|m|in`, detailed defect breakdown (`holes`, `nonManifoldEdges`, `inconsistentEdges`, `degenerate`, `duplicates`, `floaters`, `selfIntersections`), `OVERWRITE_FORBIDDEN` source-file immutability guard, post-repair disk re-diagnosis, and explicit `unrepairableDefects` / `needsHumanReview` stopping signals, documented in `domains/exchange.md` and `domains/checking.md`.
  - **Native `image/png` MCP Content Blocks (`#4946`, `#4957`)**: Updated `render_preview` and `compare_picture` to emit standard MCP `{ type: 'image', data, mimeType: 'image/png' }` content blocks alongside a base64-free text summary in `content[0]` whenever inline output is active (preserving image blocks across `paramWarnings` and `--compact` post-processing) while maintaining `structuredContent` compatibility and `out` / `diffOut` file-only omission semantics; trimmed all `FriendlyError` hints in `errors.ts` to `<= 120` chars.

## [0.5.57] - 2026-12-21

### Highlights — Simultaneous SE(3) Closed-Loop Document Mate Solver & Cached Snapshot Rebuild Report Integrity (`#4845`, `#4942`, `#4955`)
- **Assembly Closed-Loop Document Mate Solver (`@barocss/cad-model`)**:
  - **Simultaneous SE(3) Closed-Loop Routing (`#4845`, `#4942`, `#4955`)**: Added `reconcileClosedLoopSubgraphs` (`closedLoopDocSolver.ts`) wired into `solveAssembly` (`mates.ts`) so multi-link closed kinematic loops anchored to `base` or `grounded` parts (four-bar linkages, crank-sliders, parallel grippers) solve simultaneously via `solveClosedLoopMechanism` (`1e-8 mm` closure tolerance) instead of refusing with `It closes a loop` or sequential DAG `Conflicts with Concentric` errors.
  - **Driver Pose Preservation, Link Mobility & Unreachable Diagnostics (`#4845`, `#4955`)**: Preserves user-driven ground-hinged link poses via 2-stage solving with collinear dead-center escape, classifies per-link rotary vs sliding `freedom` (`{ turns: 0, slides: 1 }` on crank-slider pistons), and appends exact residual diagnostics (`residual X.XX mm — check link lengths or dead-center limits`) when an anchored loop is geometrically unreachable while preserving `LOOP_REASON` on unanchored floating cycles.
- **Evaluation Cache Rebuild Profiling (`@barocss/cad-model`)**:
  - **Cached Snapshot `reused` Feature Accounting (`#4955`)**: Fixed `evaluateDoc` and `evaluateDocAsync` (`evaluate.ts`) so `partSnapshotCache` hits report `evaluated: []`, full `reused` feature sets, and zeroed kernel call counters in `rebuildReport` (`O10`) while preserving `CadPartSnapshot` object identity in `reevaluate`.

## [0.5.56] - 2026-12-21

### Highlights — Authored-Order Assembly Mate Precedence, Built-In Library License Hygiene & Standards Provenance Allowlist (`#4942`, `#4953`)
- **Assembly Mate Solver & Built-In Catalog Hygiene (`@barocss/cad-model`)**:
  - **Chronological Prefix Maximality for Sign-Free Mates (`#4942`, `#4953`)**: Preserved authored-order precedence in `solveOne` (`trySolveDirectionSubset([...accepted, term])`) so compatible sign-free `Concentric`, `Slot`, `Screw`, and `roundPair` mates retain full multi-mate solvability while an incompatible later mate (e.g. `Coincident 2`) is deterministically rejected citing the earlier mate (`Conflicts with Concentric 1`) instead of reporting a self-contradiction.
  - **Built-In Library License & A6.5 Standards Allowlist Hygiene (`#4953`)**: Normalized `enclosure.json`, `materials.json`, and `tslot-20.json` license fields to clean `"CC0-1.0"` strings and removed untracked standard designators from user-parameterized geometric feature command docs (`standards.test.ts` 100% green).

## [0.5.55] - 2026-12-21

### Highlights — Unattached Sketch `Extrude`/`Revolve` Booleans, Multi-Region `Revolve`, Curved Coedge Self-Touch Precision & 10-Part Mechanical E2E Suite (`#4942`, `#4951`)
- **Unattached Datum/Offset Sketch Booleans & Multi-Region `Revolve` (`@barocss/cad-model`)**:
  - **Unattached `Extrude` & `Revolve` Boolean (`Join` / `Cut` / `Intersect`) Unblocking (`#4942`, `#4951`)**: Scoped `canUseLegacyExtrudeJoin` so `ctx.extrudeJoinLooks` no longer blocks `overlappingSolidOf` on non-upright B-Rep solids, offset planes at or above the solid, or perpendicular/angled datum sketches (`XZ`, `YZ`, `Offset Plane`); added midplane symmetric `Through all` `Extrude Cut` across both sides of a solid, `driven-sketch` resolution in `oneProfile`, and 3D swept-bounding-box target resolution (`inferredRevolveTarget`) for unattached `Revolve` (`Join` / `New` / `Cut` / `Intersect`).
  - **Multi-Region & Mixed Open+Closed Sketch `Revolve` (`#4942`, `#4951`)**: Preserved closed regions when open dangling curves coexist with closed shapes in `openProfileOf` / `profileOf`, and added `Region` selection (`All regions` / individual region) plus `extractSketchRegionNode` to `revolveCommand` so multi-region sketches revolve cleanly without `CAPABILITY` refusals.
  - **10-Part Real Mechanical Engineering E2E Benchmark (`#4942`, `#4951`)**: Added `real-mechanical-parts-e2e-4942.test.ts` validating strict B-Rep manifoldness, upstream parametric edit rebuilds, and `0.00000%` STEP AP214 round-trip volume fidelity across 10 mechanical parts (L-bracket, flanged drive shaft, injection-molded enclosure, hydraulic cross-bore manifold, square-to-round duct, swept pipe elbow, half-moon cam plate, heat sink fin array, clevis fork yoke, and surface-to-solid hybrid cover).
- **B-Rep Kernel Curved Coedge Self-Touch Precision (`@barocss/cad`)**:
  - **Exact Curved NURBS Coedge Trim Refinement in `checkClosedShellEdgeOnFaceSelfTouch` (`#4942`, `#4951`)**: Added NURBS control-point convex-hull AABB padding, 32-step coarse loop sampling, and on-demand local `64 × 64` curved-trim refinement (`< 3 nm` sagitta), eliminating false `NON_MANIFOLD_TANGENT_CONTACT` refusals on valid narrow (`0.25 mm`) curved seal grooves while preserving exact knife-edge pinch detection.

## [0.5.54] - 2026-12-21

### Highlights — B-Rep Boundary/Grazing/TNP Hardening (`#4942` Track 2), Seam-Split Periodic Surface Offset/Unstitch/Untrim & STEP AP214/AP242 Golden Corpus Gate (`#4919`, `#4942` Track 3, `#4949`)
- **B-Rep Kernel Boundary, Grazing Boolean, TNP & Periodic Surface Hardening (`@barocss/cad`)**:
  - **Exact-Boundary Fillet/Chamfer Orientation Symmetry & Complete `safeMax` Metadata (`#4942`, `#4949`)**: Unified upright-vertical and horizontal corner fillet/chamfer exact-boundary consumption margins (`1e-5` mm) so `R = W` and `R = W - 1 µm` succeed symmetrically across orientations while `R = W + 10 µm` deterministically refuses with `RADIUS_EXCEEDS_FACE` and exact `context.safeMax`; added opposing-chamfer budget validation (`d1 + d2 > W`) and `safeMax` metadata across asymmetric chamfers, trihedral corners, and cylinder caps.
  - **Grazing Boolean Seam Micro-Gap Retry & `NON_MANIFOLD_TANGENT_CONTACT` (`#4942`, `#4949`)**: Added sub-micrometer (`<= 2 µm`) analytic/polyhedral grazing retry across seam-aligned and non-seam cylindrical/planar walls, and structured `NON_MANIFOLD_TANGENT_CONTACT` diagnostics on exact zero-thickness interior/exterior tangency.
  - **Layer-0 Persistent TNP Retention & Broken-Reference Candidate Ranking (`#4942`, `#4949`)**: Added `tnp-reference-diagnostics.ts` (`TNP_BROKEN_REFERENCE` / `TNP_DRIFTED_REFERENCE` with ranked `{ id, score, centroid, normal, bounds }` candidates) and verified 100% semantic reference retention across parametric dimension/topology edits.
  - **Seam-Split Periodic Surface Resolution (`#4949`)**: Resolved base periodic face names (e.g. `cyl.side0`) against their `#1/#2` seam-split B-Rep halves in `offset-surface`, `unstitch-surface`, `untrim-surface`, and `part-expect` area-weighted composite signatures so cylindrical surface offset/copy (`+5 mm`, `-2 mm`, `0 mm`) and unstitch succeed cleanly.
- **STEP AP214/AP242 Golden Corpus & Loss Classification Gate (`@barocss/cad`, `@barocss/cad-interop`)**:
  - **AP242 Surface Color Reader, Golden STEP Corpus & Loss Gate (`#4919`, `#4942`, `#4949`)**: Added AP242 `SURFACE_STYLE_RENDERING_WITH_PROPERTIES` color extraction, 3 CC0-1.0 golden STEP fixtures (AP214 mm, AP242 multi-part assembly mm, AP214 imperial INCH assembly), `step-corpus-loss.ts`, and `step-corpus-benchmark.ts` enforcing `< 0.1%` volume/mass error, zero silent entity drops, and downstream B-Rep edit round-trips.

## [0.5.53] - 2026-12-20

### Highlights — Zero Known B-Rep Kernel Failures (`#4942` Track 1) & Fused Zero-Copy React Worker Pipeline (`#4941`, `#4943`)
- **B-Rep Kernel Boundary & Admission Hardening (`@barocss/cad`)**:
  - **Zero Known B-Rep Kernel Test Failures (`#4942`, `#4943`)**: Scoped planar-cap `transformFaceBrep` fallback strictly to filleted-backed solids combining perpendicular planes and parallel-axis cylinders (`box-wall-offset`), enforced straight-wall and complete `{'#1', '#2'}` split-chart capability guards on revolved shells (`capsule-shell`), restored canonical `wrap`/`arcAt` grouping with wraparound-only `unwrapRing` cylinder re-charting (`part-closed-l-shell-caps`), and deduplicated sub-tolerance near-terminal rolling-ball breaks with monotonic `<= 2048` station refinement (`api-variable-fillet`, `open-circular-variable-fillet`).
- **Fused Zero-Copy Worker Evaluation & Viewport Hooks (`@barocss/cad-react`)**:
  - **Single-RPC Worker Evaluation, Tessellation & Session DAG Cache (`#4941`)**: Connected `useCadWorkerDocument`, `workerMeshesToDisplayMeshes`, and `<CadViewport />` directly to `CadWorkerClient.evaluateAndTessellatePart` with per-session Feature-DAG cache reuse, `AbortController` supersession cancellation, and `omitBrep: true` `2d-svg` fallback while preserving zero runtime kernel imports on the main thread.

## [0.5.52] - 2026-12-20

### Highlights — K1–K6 Analytic Boolean/Tessellation Throughput, Zero-Copy Worker RPC, CAE Closed-Loop Mechanism Corpus & Mesh Topology (`#4851`, `#4853`, `#4932`, `#4935`)
- **Analytic Boolean, Stitching, Tessellation & Worker RPC Throughput (`@barocss/cad`)**:
  - **Bit-Identical K1–K6 Boolean/Tessellation Throughput & Zero-Copy Worker RPC (`#4935`)**: Eliminated redundant 3D boundary NURBS tabulations, upgraded hole tessellation to `O(N + H)`, added allocation-free Levenberg–Marquardt surface evaluators, fast clamped B-Rep validation, pairwise intersection pruning with precomputed `CurvePolyInfo` cut deduplication, lazy in-memory unit orthogonal trihedral corner fillet templates, and session-cached zero-copy worker RPC transfers while keeping the bundle well within the gzip budget.
  - **Analytic Boolean Stitching & Spatial Self-Touch Optimization (`#4932`)**: Split boolean stitch helpers (`boolean-stitch-cleanup`, `boolean-stitch-curve-fit`, `boolean-stitch-self-touch`) and added `O((V + E) log V)` spatial self-touch routing with exact per-entity tolerances and `PointSet3.find` frozen-edge vertex resolution to preserve bit-identical manifoldness.
- **CAE Closed-Loop Mechanism Corpus & Convergent Mesh Topology (`@barocss/cad-cae`, `@barocss/plugin-convergent-mesh`)**:
  - **Closed-Loop Mechanism Accuracy Corpus & Regression Gate (`#4853`)**: Added closed-loop mechanism accuracy corpus evaluator (`closed-loop-corpus.ts`) and regression gate (`#4846`).
  - **Indexed Triangle Mesh Topology Analyzer (`#4851`)**: Added indexed triangle mesh topology analyzer (`mesh-topology.ts`) for manifoldness, boundary-loop, and non-manifold edge diagnostics.

## [0.5.51] - 2026-12-19

### Highlights — Dual-BVH High-Poly Overlapping Clearance & Fast Large-Assembly Clash Mode (`#4923`, `#4924`)
- **Dual-BVH Mesh Clearance & Large-Assembly Curved Boolean Skip (`@barocss/cad`)**:
  - **Flat Typed-Array Triangle BVH & Crossing Early Exit (`#4923`, `#4924`)**: Added per-body flat binary Triangle BVH (`FlatMeshBvh`), per-triangle chord sagitta tracking (`triSagitta`), and `O(log T)` BVH interior-point ray/margin checks in `measurePreparedClearance`, terminating Dual-BVH traversal immediately upon `strictCrossing` and probing lower-triangle-count solids first.
  - **Planar-Crossing, Deep-Witness & Fast Large-Assembly CSG Skip (`#4923`, `#4924`)**: Skipped expensive 3D NURBS/B-Rep `booleanAnalytic` CSG on zero-sagitta planar crossings, deep interior penetrations beyond `maxCurvedSagittaMm + touchTol`, and `computeExactVolume: false` large-assembly runs, cutting 108-part (`5,778`-pair, `74,170`-triangle) interference/clearance analysis from `> 180,000 ms` down to `617.5 ms` and 38-part (`703`-pair) down to `240.5 ms`.

## [0.5.50] - 2026-12-19

### Highlights — Assembly Clearance & Interference Pruning, Large-Assembly GLB Packet Limit Lift & Loft Plane Diagnostics (3 commits, `#4904`–`#4908`)
- **Assembly Interference & Minimum Clearance Performance (`@barocss/cad-model`)**:
  - **Triangle-Level AABB Disjoint Pruning & Non-Blocking Clearance (`#4904`, `#4907`, `#4908`)**: Added per-triangle AABB overlap pre-filtering inside `checkAssemblyInterference` to prune disjoint triangle pairs before exact Möller/exact-volume intersection tests, and eliminated redundant exact-volume Boolean recomputation inside `measureMinClearance` (bringing 48-body assembly interference + minimum-clearance evaluation down to ~37 ms).
- **Large-Assembly GLB Interop & Feature Diagnostics (`@barocss/cad-interop`, `@barocss/cad-model`)**:
  - **4,096-Packet Multi-Mesh Preview GLB Export (`#4905`, `#4906`, `#4908`)**: Raised the packet cap in `encodeCadPreviewGlb` from `32` to `4,096` preview packets so large multi-occurrence assemblies (38–108+ bodies) export cleanly to binary glTF 2.0 (`.glb`) without hitting the legacy 32-packet guard.
  - **Coplanar Loft Sketch-Plane Diagnostic (`#4905`, `#4906`, `#4908`)**: Clarified `loft` validation error messages when two or more profile sections lie on the same or non-offset sketch plane, guiding callers to offset profile planes along the loft normal.

## [0.5.49] - 2026-12-18

### Highlights — Workspace Modularization (`@barocss/cad/spi`, `@barocss/cad-solver`, `@barocss/cad-drawing`, `@barocss/cad-agent`), Plugin DIP Decoupling & Manufacturing/CAE/MCP Validators (33 commits, `#4840`–`#4894`)
- **Workspace Package Architecture & Public Subpath Surface (`@barocss/cad`, `@barocss/cad-solver`, `@barocss/cad-drawing`, `@barocss/cad-agent`, `@barocss/cad-model`)**:
  - **Formal `@barocss/cad/spi` Export & 23-Package MIT SDK Suite (`#4852`, `#4894`)**: Exposed `@barocss/cad/spi` as a formal subpath export in `packages/barocss-cad` and extracted three standalone cycle-free MIT workspace packages — `@barocss/cad-solver` (2D/3D GCS, planar region & vector-network topology, freehand ink inference, SE(3) assembly mate solver), `@barocss/cad-drawing` (associative 2D engineering views, GD&T annotations, title blocks, diagnostics, SVG/PDF/DXF sheet exporters), and `@barocss/cad-agent` (unified AI agent tool dispatch, MCP JSON Schema catalog, brief/spec verification, timeline scripts, multi-view visual review) — while preserving backward-compatible re-export shims.
  - **Plugin Dependency Inversion & Upward-Layer DAG Cleanup (`#4852`, `#4862`–`#4867`, `#4871`, `#4888`, `#4894`)**: Added a Tier-0 extension registry in `@barocss/cad-model` to invert direct runtime dependencies on `@barocss/plugin-*` packages into CLI/runtime registration paths (retaining full end-to-end PLY/E57 point-cloud integration tests), cut upward-layer imports, and eliminated sketch runtime strongly connected components (`0` new runtime SCCs; `@barocss/cad` at `0` runtime SCCs).
  - **Cohesive Domain Decomposition Across B-Rep & Model Layers (`#4852`, `#4854`–`#4861`, `#4872`, `#4874`–`#4876`, `#4879`–`#4881`, `#4885`, `#4889`)**: Split 110 KB+ monolith modules across B-Rep healing, NURBS span basis, mass-boundary checks, blend/edge-finish diagnostics, and part-model/types in `@barocss/cad`, as well as engine evaluators, sketch graph operations, feature specs/graphs, mechanical edit fields, commands, and pure `util/*` body/thread/fastener/cut-list/mass helpers in `@barocss/cad-model`.
- **CAE, CAM, Additive Manufacturing & MCP Parity (`@barocss/cad-cae`, `@barocss/plugin-lattice-3mf`, `@barocss/plugin-vcarve-text`, `@barocss/cad-cli`)**:
  - **Assembly Design-Rules Validator (`#4841`, `#4849`)**: Added deterministic assembly design-rules validation checks in `@barocss/cad-cae`.
  - **Additive Overhang & V-Carve Ball-Nose Helpers (`#4842`, `#4848`)**: Added overhang assessment and layer-count helpers in `@barocss/plugin-lattice-3mf`, and ball-nose scallop height, stepover, and effective radius helpers in `@barocss/plugin-vcarve-text`.
  - **MCP Tool Catalog Parity Checker (`#4787`, `#4840`)**: Added a pure TypeScript parity checker verifying MCP catalog definitions against registered CLI/runtime tools in `@barocss/cad-cli`.

## [0.5.48] - 2026-12-18

### Highlights — Major Multi-Domain Platform Milestone (117 PRs, `#4651` · `#4692`–`#4836`: Kernel B-Rep/Sketch/SubD/STEP Fixes, GPU Shaders, CAM/CAE/Sim2Real, Sheet/Frames/Parts/Plastics Helpers, React Assembly DSL, Interop & MCP Lifecycle Contracts)
- **B-Rep Kernel, Sketch, Surface & STEP Fixes (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-interop`)**:
  - **Tessellation, Chamfer, Cutout & Surface Fixes (`#4651`, `#4699`, `#4702`, `#4704`, `#4710`, `#4721`, `#4812`, `#4814`)**: Balanced surface tessellation UV metric with normal turning (`#4208`), generalized holed-face pinch relief (`#4196`), promoted full tangent chamfer chains before wedge cuts (`#4198`), refused off-seam internally tangent cylinder/sphere differences (`#4689`), normalized/validated `brepToSubdCage` inputs (`#4697`), omitted coplanar symmetry-plane faces in `applySubdMirrorSymmetry` (`#4715`), fixed inward cylinder angle ordering in `fitSurfaceForPiece` (`#4782`), and fell back to trimmed planar caps for planar G1=C0 loops (`#4781`).
  - **STEP Unit Scaling & Coded Input Validation Guards (`#4692`, `#4695`, `#4708`, `#4720`, `#4723`, `#4778`, `#4799`, `#4800`, `#4816`, `#4822`)**: Normalized STEP assembly units to mm and eliminated duplicate scaling across references, editable copies, provenance, and corpus audits (`#4691`); added shared numeric input guards and coded `BrepError('INPUT')` validation for `exportIGES`, `healBrep`, `offsetShell`, `projectBrepHiddenLines`, `thickenSolid`, and `solveGcs2D` (`#4273`, `#4718`); added length/angle unit conversion helpers.
  - **Sketch, Procedural, Features & Mixed-Dimension Cell Model (`#4736`, `#4737`, `#4739`, `#4740`, `#4751`, `#4752`, `#4754`)**: Added persistent vector-network graph (`#3552`), planar region extractor with virtual splits (`#3553`), curved-face tangent-plane hole resolver (`#4170`), V-E-F-B mixed-dimension cell model (`#3593`), 3D curve-driven pattern sampler & safe expression evaluator, procedural node graph DAG & implicit TPMS infill (`#3456`), and freehand ink-to-constrained-sketch beautifier (`#3468`).
- **CAE, Physics, CAM & Sim2Real Robotics (`@barocss/cad-cae`, `@barocss/physics`, `@barocss/cad-interop`, `@barocss/cad-model`)**:
  - **Structural FEA, Topology Optimization, Dynamics & Robotics (`#4717`, `#4728`, `#4731`, `#4753`, `#4758`, `#4767`, `#4772`, `#4789`, `#4790`, `#4803`, `#4804`, `#4805`, `#4815`, `#4819`, `#4832`, `#4834`)**: Added fatigue/modal/buckling MCP adapters (`#3732`), SIMP voxel topology optimization (`#3467`), OpenUSD UsdPhysics / MuJoCo MJCF / ROS2 URDF Sim2Real exporter & round-trip verifier (`#3717`, `#3720`), Timoshenko 12×12 beam stiffness & weld sizing, multi-convex collision proxies, forward-dynamics contact/torque verification (`#4789`), single-joint trajectory time-scaling (`#4791`), von Mises/principal stress & safety factor helpers, primitive inertia tensors, 1-DOF harmonic oscillator helpers, FEA input validation & alias normalization (`#4801`, `#4802`), and sweep metric provider + outcome ledger builder (`#4787`).
  - **CAM Backplotter, Soft Jaws, IPW Simulation & Gated Release (`#4706`, `#4727`, `#4733`, `#4734`, `#4741`, `#4745`, `#4746`, `#4766`, `#4773`, `#4780`)**: Added typed CAM job spec & MCP tool surface (`#3743`), gated machine/post/G-code release workflow (`#4712`), 6-inch vise soft-jaw & CNC setup sheet generator (`#3463`), RS-274/Fanuc/Haas G-code backplotter with gouge/collision checks (`#3464`), tri-dexel IPW stock simulation & trochoidal slot path helper, milling feeds/speeds/MRR/power helpers, and closed-loop dogbone filtering fixes (`#4700`, `#4701`).
- **Sheet Metal, Structural Frames, Standard Parts, Plastics, Routing & Plugins (`@barocss/cad-sheet`, `@barocss/cad-frames`, `@barocss/cad-parts`, `@barocss/plugin-*`)**:
  - **Sheet Metal & Frames (`#4750`, `#4757`, `#4774`, `#4775`, `#4783`, `#4786`, `#4806`, `#4821`, `#4830`, `#4831`)**: Added 3-bend corner relief DXF & press-brake sequence verifier, bend allowance/OSSB/BD/flat length helpers (rejecting flanges shorter than outside setback, `#4788`), air-bending tonnage & Gardiner springback/overbend helpers, structural beam cross-section/Euler-Bernoulli deflection/Euler buckling helpers, member utilization & weld throat sizing, and 1D linear stock bar nesting & cut-list formatter.
  - **Parts, Plastics, Lattice, V-Carve, Mesh, AI-Diff & PLM Streaming (`#4760`, `#4776`, `#4796`, `#4798`, `#4807`, `#4809`, `#4811`, `#4813`, `#4818`, `#4820`, `#4823`, `#4829`, `#4835`)**: Added ISO metric bolted joint preload/torque, spur gear mesh & center-distance, open-belt length & pulley wrap-angle helpers, standard engineering material constants, draft-angle sizing, V-bit profile & equal-step pass helpers, Gibson-Ashby lattice mechanics, partial cylinder/fillet-arc mesh recognizer & triangle quality metrics, AI-diff numeric delta/IoU metrics, HLOD screen-coverage & LOD selection helpers, and plugin-runtime manifest/semver/capability validators.
- **2D Projection, ECAD/MCAD Interop, Assembly, GPU & React DSL (`@barocss/cad-projection`, `@barocss/cad-interop`, `@barocss/gpu`, `@barocss/cad-react`)**:
  - **Auto-Dimensioning, Routing, Assembly Animation & Interop (`#4719`, `#4724`, `#4735`, `#4747`, `#4748`, `#4749`, `#4755`, `#4759`, `#4769`, `#4770`, `#4785`)**: Added datum-driven zero-overlap 2D auto-dimensioning with DXF/Vector PDF export, ISO 2768-1 linear tolerance lookup, ECAD-MCAD IDF 3.0 / IDX v3.0 / KiCad Edge.Cuts / ECO handshake, port-to-port 3D routing & DXF nailboard (`#3465`), keyframe animation timeline & SVG manual (`#3466`), associative in-context geometry projection (`#3451`), LDraw `.ldr/.mpd` importer/exporter (`#3755`), `barocss-library/1` portable material library (`#4173`), and drawing import MCP contract (`#3713`).
  - **WebGPU Rendering & Declarative React Assembly DSL (`#4761`, `#4762`, `#4763`, `#4764`, `#4765`, `#4768`, `#4771`, `#4777`, `#4779`)**: Added stencil multi-plane section capping & ISO 128 hatch WGSL (`#3475`), 17×17 MRT pick snap-aperture reducer (`#3476`), Hi-Z occlusion culling & meshlet LOD, A-Trous denoiser/dielectric optics/shadow-catcher, smooth silhouette & MatCap inspection shaders, and declarative Assembly DSL IR/bindings/components/`publishedElements` (`#4419`).
- **MCP Lifecycle, Agent Contracts, Skills & Benchmarks (`@barocss/cad-cli`, `@barocss/cad-model`, plugin manifests)**:
  - **MCP & Agent Harness (`#4696`, `#4713`, `#4716`, `#4722`, `#4725`, `#4726`, `#4729`, `#4730`, `#4732`, `#4738`, `#4742`, `#4743`, `#4744`, `#4756`, `#4784`, `#4797`, `#4808`, `#4810`, `#4817`, `#4826`, `#4828`, `#4833`, `#4836`)**: Added agent plugin marketplace manifests & 5 outcome workflow skills (all plugin manifests lockstep-synced to `0.5.48`), mechanical-verification domain (`#3733`), repair-loop policy & 5-state `EvidenceReport` design intent checks (`#3704`, `#3710`), named MCP profiles & exposure policies (`#3707`, `#4787`), clarification protocol (`#3708`), unified assembly/robot MCP lifecycle (`#4412`, `#3718`), transaction preview/commit & checkpoint/restore/diff contracts (`#4794`), structured `run_script` permission guard & script API reference generator (`#4792`, `#4795`), feature-DAG 3-way merge, BOM CSV/Markdown formatters, deterministic kernel benchmark gate (`#3542`), v0.5.0 E2E pipeline suite (`#3541`), photo-to-parametric & history-edit survival corpus evaluators (`#4824`, `#4825`), and design-sweep outcome ledger builder.

## [0.5.47] - 2026-12-17

### Highlights — CAM 2.5D Operations & Safety/Release Gates, Manufacturing Approval Gate, ISO Drawing Callouts & Kernel Input/Boolean Hardening (11 PRs)
- **CAM & Manufacturing Pipelines (`@barocss/cad-model`, `@barocss/cad-cli`) (#3741, #3742, #3744, #3745, #3746, #3750, #3751, #3711, #4676, #4682, #4694)**:
  - **2.5D CAM Operations, Dressups, Machine Definitions & Canonical Feature Pipeline (`#3744`, `#3750`, `#3741`, `#4694`)**: Added 2.5D CAM operations and dressups, machine definitions & post-processor converter, and canonical feature-to-toolpath pipeline.
  - **G-Code Release Gate, CNC Safety Contract, Tool Library Provenance & Post-Processor Config (`#3742`, `#3751`, `#3745`, `#3746`, `#4682`)**: Added deterministic G-code release gating, CNC safety contract enforcement, tool library provenance tracking, and post-processor configuration schemas.
  - **Manufacturing Job Preparation Gate & Hash-Bound Approval (`#3711`, `#4676`)**: Added manufacturing job preparation validation gate with cryptographic hash-bound approval records.
- **2D Technical Drawing Callouts (`@barocss/cad-projection`, `@barocss/cad-model`) (#3453, #4273, #4677, #4683)**:
  - **ISO 1302 Surface Texture & ISO 2553 / AWS A2.4 Weld Callout Symbols (`#3453`, `#4677`)**: Added standardized surface-texture and weld symbol rendering in `@barocss/cad-projection`.
  - **Drawing `formatNumber` Non-Finite Refusal (`#4273`, `#4683`)**: Refused `NaN`/`Infinity` values in drawing dimension `formatNumber` with structured input errors.
- **B-Rep Kernel Booleans, Seam Intersections & Coded Input Guards (`@barocss/cad`, `@barocss/cad-sheet`) (#4615, #4636, #4224, #4273, #4678, #4680, #4681, #4686, #4688, #4693)**:
  - **Near-Tangent Sphere–Torus Seam Intersections (`#4615`, `#4680`)**: Handled near-tangent sphere-to-torus seam intersection cuts without dropping boundary curves.
  - **Internally Tangent Cylinder Subtract Refusal (`#4636`, `#4686`)**: Refused internally tangent cylinder subtractions cleanly under `nonManifold: 'refuse'`.
  - **Kernel Boolean Empty-Result Contract (`#4224`, `#4681`)**: Documented and locked the canonical Boolean empty-result contract.
  - **Coded `INPUT` Guards Across Kernel & Sheet APIs (`#4273`, `#4678`, `#4688`, `#4693`)**: Returned coded `BrepError('INPUT')` errors for invalid inputs across thread-profile builders, `exportIGES`, `importStep`, `thickenSolid`, `sweepSolid`, `booleanAnalytic`, and `recognizeSheetBends`.

## [0.5.46] - 2026-12-17

### Highlights — STEP Length-Unit Scaling & Split, Optimization/Spec/Grounding MCP Lifecycle, PCB Enclosure & BOM, TopoKey v2 & Exploded Balloons, Fillet Corpus, Rescue Pipeline & API Input Guards (23 PRs)
- **STEP Interop & Kernel Geometry Fixes (`@barocss/cad`, `@barocss/cad-interop`) (#4613, #4213, #4623, #4616, #4285, #4273)**:
  - **STEP `LENGTH_UNIT` Scaling & `step-import.ts` Split (`step-length-unit-internal.ts`, `step-import.ts`) (#4613, #4666)**: Applied `GLOBAL_UNIT_ASSIGNED_CONTEXT` `LENGTH_UNIT` scaling (SI prefixes, `INCH`, chained `FOOT`) to all linear STEP quantities before B-Rep/mesh construction and split `step-import.ts` into 7 unidirectional DAG modules.
  - **Trimmed Straight Chamfer Edge Remapping (`part-finish.ts`) (#4213, #4674)**: Added a collinear trimmed-edge fallback in `finishEdges()` so all-edge chamfers on concave extrusions succeed across distances.
  - **Coplanar Flat Panel Cap Guard (`#4623`, `#4664`)**: Guarded `capSurfaceSheet` against coplanar flat panel caps.
  - **Near-Tangent Co-Tessellation & Concave Fillet Fan Orientation (`#4616`, `#4285`, `#4652`)**: Tightened adaptive weld tolerance on near-tangent boundary branches in `coTessellateBrepWatertight` and aligned concave corner outer-wall fan sense to prevent self-folding.
  - **Coded API Input Refusals (`#4273`, `#4645`, `#4671`)**: Returned coded `BrepError('INPUT')` / `SOLID_MASS` errors for invalid `exportStep`, `tessellateBrep` (with `segmentsPerQuarter` `1..256` clamp), `checkBrep`, `brepMassProperties`, `brepSurfaceArea`, `thickenSolid`, and `sweepSolid` inputs.
- **Assembly, Drawing & Robotics (`@barocss/cad-model`, `@barocss/cad-interop`, `@barocss/cad-parts`) (#4414, #4416, #4417, #3754, #3719, #4481, #4482, #4480)**:
  - **TopoKey v2 Mate Rematching, Exploded Drawing Balloons & URDF/MJCF Import (`#4414`, `#4416`, `#4417`, `#4643`)**: Added cut-aware TopoKey v2 mate rematching, exploded view HLR trails/item balloons on drawing sheets, and URDF/MJCF actuator/damping/armature import and validation.
  - **Assembly Manual Exporter with Delta BOM (`#3754`, `#4665`)**: Added printable HTML assembly manual export with Delta BOM support.
  - **Feetech STS3215 Hobby Servo Catalogue & Drafts (`#3719`, `#4675`)**: Added STS3215 servo catalogue entries and parametric bracket/gripper drafts.
  - **PCB-to-Enclosure Tray Draft, BOM Merge & Standard Connectors (`#4480`, `#4481`, `#4482`, `#4656`, `#4658`, `#4662`)**: Added parametric PCB-to-enclosure tray draft generation (`pcbEnclosureDraft.ts`), PCB component merge into assembly BOM by `refdes`, and built-in standard connector catalog rows.
- **CLI / MCP Lifecycle & Grounding (`@barocss/cad-cli`, `@barocss/cad-model`) (#4447, #4448, #4451, #4596, #4452)**:
  - **Optimization MCP Lifecycle with Re-Verification & Evidence (`optimizationLifecycle.ts`, `index.ts`) (#4448, #4659)**: Exposed `optimize_goal_seek`, `optimize_multivariate`, and `optimize_pareto_sweep` with baseline deltas, automatic `checkSpec` re-verification, and SHA-256 evidence hashes.
  - **Brief / Requirements / `check_spec` MCP Lifecycle (`#4447`, `#4668`)**: Exposed structured brief, requirements, and `check_spec` lifecycle tools in `@barocss/cad-cli`.
  - **Draft Dimension Warnings & `strictGrounding` Gate (`#4451`, `#4663`)**: Added warnings for unconfirmed draft dimensions and an opt-in `strictGrounding` gate.
  - **Common `stateSummary` Builder & Outcome Ledger (`#4596`, `#4452`, `#4660`, `#4661`)**: Added shared post-edit `stateSummary` builder and outcome ledger record schema with digest verification.
- **Quality Gates, Corpus, Routing & Build (`@barocss/cad`, `@barocss/cad-model`) (#4602, #4606, #4610, #4611, #3712, #4655)**:
  - **Fillet Corpus Scoreboard & CI Ratchet (`#4602`, `#4669`)**: Added fillet corpus scoreboard, CI ratchet, and rescue promotion support.
  - **Privacy-Safe Rescue Pipeline (`#4606`, `#4670`)**: Added privacy-safe rescue collection, clustering, and promotion pipeline.
  - **External Fit-Case Schema & DFM Window Report (`#3712`, `#4673`)**: Added fit-case schema, provenance guard, DFM window report, and documentation.
  - **Prompt Rule Audit Harness & Routing Policy (`#4610`, `#4611`, `#4667`, `#4672`)**: Added prompt rule classification catalog/ablation eval harness, model/effort routing policy doc, and task cost ledger schema.
  - **Workspace `tsc` Build Heap Limit (`#4655`)**: Passed `--max-old-space-size=4096` in `scripts/build-workspace-tsc.mjs` to prevent V8 heap OOM during `@barocss/cad-model` builds.

## [0.5.45] - 2026-12-17

### Highlights — Assembly 1k+ Incremental Solver & Hole Replicate, Shared Measurement Registry, PCB Lifecycle CLI/MCP, Direct Counterbore Delete, Equation Surface Tolerance & Core Module Splits (8 PRs)
- **Assembly Scale, Hole-Pattern Replication & Exploded 2D Projection (`@barocss/cad`, `@barocss/cad-model`) (#4416, #4418, #4635)**:
  - **Hole-Pattern Replication, Smart Fasteners & Multi-Exploded 2D Projection (`replicate.ts`, `explode.ts`) (#4416)**: Added `detectCoaxialHolePatterns`, `replicateToHolePattern`, `insertSmartFasteners`, and immutable `buildExplodedViewSnapshot` / `buildMultiExplodedViews` / `projectExplodedViewSnapshot`.
  - **1,000+ Part Scale, `LazyAssemblyBrepStore` & Incremental Solver (`incremental-solver.ts`, `cad-assembly.ts`) (#4418)**: Added connected-component mate partitioning with dirty-only incremental solving (`solveAssemblyIncremental`), on-demand B-Rep caching/eviction, and raised assembly document scale limits to 1,024 parts / 10,000 instances / 64 hierarchy depth.
- **Measurement Registry & PCB Lifecycle CLI/MCP (`@barocss/cad-model`, `@barocss/cad-cli`) (#4444, #4475, #4638, #4641)**:
  - **Shared Measurement Registry (`measurementRegistry.ts`, `spec.ts`, `domainTypes.ts`) (#4444, #4638)**: Added a unified measurement registry for requirements and optimization (`fea_safety_factor`, `dfm_score`, `unit_cost`, `max_temp`, `strain_energy`) with full exhaustive handler coverage.
  - **PCB Lifecycle MCP/CLI Module (`pcbLifecycle.ts`) (#4475, #4641)**: Exposed PCB lifecycle operations with structured refusal codes over `@barocss/cad-cli`.
- **Direct Modeling & V-Carve Equation Surface Fixes (`@barocss/cad`, `@barocss/plugin-vcarve-text`) (#4350, #4294, #4646, #4650)**:
  - **Compound Counterbore Face Expansion in `oneClickDeleteAndPatch` (`smart-direct-edit.ts`) (#4350, #4646)**: Expanded compound counterbore faces cleanly when deleting and patching holes in one click.
  - **Unmet `toleranceMM` Reporting on 3D Equation Surfaces (`equation-surface-3d.ts`) (#4294, #4650)**: Set `toleranceMet: false` and `valid: false` whenever fitted equation-surface deviation exceeds requested `toleranceMM`.
- **Unidirectional DAG Module Splits (`@barocss/cad`, `@barocss/plugin-vcarve-text`) (#4647, #4648, #4649)**:
  - Split `rolling-ball.ts` into 6 unidirectional DAG modules (`#4648`), `brep-core.ts` into 4 unidirectional DAG submodules (`#4649`), and `equation-surface-vcarve.ts` into 4 focused submodules (`#4647`) with zero behavioral drift and full golden oracle parity.

## [0.5.44] - 2026-12-17

### Highlights — Tessellation, Closed-Scan Solid Booleans, Surface Extend Miters, PCB Thermal Reporting, Assembly Mate Seeding & `brep-tessellate.ts` Split (8 Issues)
- **Tessellation & B-Rep Architecture (`@barocss/cad`) (#4619, #4297, #4243, #4627, #4639)**:
  - **Unidirectional DAG Split of `brep-tessellate.ts` (#4619, #4627)**: Split the monolithic `brep-tessellate.ts` into clean unidirectional DAG modules (`tessellate-edges.ts`, `tessellate-cylinder.ts`, `tessellate-surface.ts`, `brep-tessellate.ts`) with full golden oracle parity.
  - **Fillet-Hole Overlap Tessellation & Slot Mirror Watertight Fix (`tessellate-cylinder.ts`, `tessellate-edges.ts`) (#4297, #4243, #4639)**: Fixed fillet-hole overlap triangulation artifacts and eliminated slot-mirror non-manifold seam edges for watertight mesh export.
- **Convergent-Mesh Closed Scan Solids, Surface Extend & Rotated Subtract Pinches (`@barocss/plugin-convergent-mesh`, `@barocss/cad`) (#4608, #4609, #4618, #4634)**:
  - **Closed Sphere & Torus Single-Region Scan Solid Reconstruction (#4608)**: Split `convergent-mesh-brep.ts` into `< 32 KB` DAG modules (`convergent-mesh-fit-internal.ts`, `convergent-mesh-solid-internal.ts`) and reconstructed watertight closed full-sphere and full-torus scans into revolved multi-face analytic solids supporting strict `union`/`difference`/`intersection`.
  - **3D Mitered Cubic NURBS `extendSurfaceSheet` Overshoot & Multi-Shell Preservation (#4609)**: Blended 3D endpoint miter offsets along companion curve samples to eliminate degree-3 control-point corner overshoot and preserved disconnected multi-shell open sheets via `connectedFaceComponents`.
  - **Boundary-Touching Rotated Box Subtract Vertical Pinch Detection & Regularization (#4618)**: Extracted `prismatic-pinch-internal.ts`, regularized sub-tolerance `1e-6°` drift into strict-valid solids, and surfaced structured `CadPartError('GEOMETRY')` on genuine non-manifold vertical pinches (`1e-5°..15°`).
- **Assembly & PCB Thermal (`@barocss/cad`, `@barocss/cad-model`) (#4632, #4479, #4640, #4637)**:
  - **Preserve Initial Placement for `distance(mode: 'point')` Mate Seeding (`solver.ts`) (#4632, #4640)**: Preserved initial part placement when seeding `distance(mode: 'point')` assembly mates.
  - **PCB Component Thermal Declarations -> 3D Heat Sources & Junction Margin Report (`pcbThermal.ts`, `kicadPcbTypes.ts`) (#4479, #4637)**: Connected declared KiCad PCB component thermal specs (`powerW`, `thetaJaCPerW`/`thetaJcCPerW`, `maxJunctionTempC`, provenance) to auto-placed 3D enclosure heat sources and per-component junction margin reporting via `@barocss/cad-cae`.

## [0.5.43] - 2026-12-17

### Highlights — Assembly Kernel P0/P1, Custom Solver Lifecycle, `.bcad` Migration, CAE Evidence Binding, Boolean Fixes & `analytic-boolean.ts` Split (13 Issues)
- **Assembly Kernel P0/P1 Batch (`@barocss/cad`, `@barocss/cad-model`) (#4408, #4410, #4413, #4415, #4625)**:
  - **Unified Assembly IR (`@barocss/cad-model`) (#4408)**: Added unified `assemblyIr.ts` intermediate representation bridging Studio Assembly structures with kernel solver graphs.
  - **Sparse QR IIS Diagnostics (`@barocss/cad`) (#4410)**: Added deterministic sparse QR Irreducible Inconsistent Subsystem (IIS) diagnostics to report minimal conflicting mate/joint constraint subsets.
  - **TLAS BVH & Unchecked-Pair Diagnostics (`@barocss/cad`) (#4413)**: Added Top-Level Acceleration Structure (TLAS) BVH broadphase for assembly clearance/interference queries along with explicit unchecked-pair reporting.
  - **2-Level Fixed Subassembly & `replaceComponent` (`@barocss/cad`, `@barocss/cad-model`) (#4415)**: Supported nested 2-level fixed subassembly rigid transforms and safe in-place `replaceComponent` with topology reference reconciliation.
- **Custom Solver Infrastructure & Kernel Op Lifecycle (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-cli`) (#4598, #4599, #4601, #4626)**:
  - **`ShadowHarness` Rescue Mode (`@barocss/cad`) (#4598)**: Added shadow-execution rescue harness mode for controlled solver validation and fallback isolation.
  - **`CustomSolverFeature` SHA-256 Verification (`@barocss/cad-model`) (#4599)**: Added deterministic SHA-256 integrity verification on `CustomSolverFeature` payloads before evaluation.
  - **CLI/MCP `KernelOpLifecycleManager` & Worker Sandbox (`@barocss/cad-cli`) (#4601)**: Added lifecycle management and Worker-thread sandboxing for custom kernel operations exposed over CLI/MCP.
- **`.bcad` Schema Migration & CAE Evidence Integrity (`@barocss/cad-model`, `@barocss/cad-cae`, `@barocss/cad-cli`) (#4449, #4443, #4629, #4630)**:
  - **`.bcad` v0–v4 Migration Pipeline + `.bak` Backup (`@barocss/cad-model`) (#4449, #4629)**: Added deterministic v0→v4 `.bcad` schema migrators and automatic `.bak` backup creation on open prior to upgrading legacy documents.
  - **CAE `EvidenceReport` SHA-256 Binding & Strict Gate (`@barocss/cad-cae`, `@barocss/cad-cli`) (#4443, #4630)**: Bound `EvidenceReport` artifacts to geometry/mesh SHA-256 digests and added an optional `check --strict` CLI verification gate.
- **Analytic & Tolerant Boolean Fixes & Architecture (`@barocss/cad`) (#4348, #4274, #4222, #4620, #4628, #4631)**:
  - **Helical Oil Groove Multi-Branch NURBS Revisit, `nonManifold: 'refuse'` & Tangent-Subtract Pinch Refusal (#4348, #4274, #4222, #4631)**: Fixed multi-branch NURBS revisit splitting for helical oil grooves, fixed `nonManifold: 'refuse'` enforcement, and refused tangent-subtract pinch degeneracies with structured diagnostics.
  - **Unidirectional 5-Module DAG Split of `analytic-boolean.ts` (#4620, #4628)**: Refactored `analytic-boolean.ts` into a pure 5-module unidirectional DAG (`runtime-sccs=0`) with 23/23 export parity and zero behavioral change.

## [0.5.42] - 2026-12-17

### Highlights — Engine Deep QA Batches #58–#61 (8 Core Boolean, Tessellation, Facet-Boolean, Shell, Performance & Frames P1 Fixes)
- **Analytic & Tolerant Boolean, Hybrid Mesh & API Fixes (`@barocss/cad`)**:
  - **Branch-Cut-Free Cylinder Chart Unwrapping & Strict `booleanTolerant` Finalization (`analytic-boolean.ts`, `tolerant-ssi-boolean.ts`) (#4594, #4607)**: Continuously unwrapped partial cylinder face loops along coedge traversal so `s.ref ± π` never slices an interior edge into a near-360° open chart with a self-crossing UV loop, and upgraded `booleanTolerant` finalization to `checkBrep(..., { strict: true })`.
  - **Re-Charted Analytic Surface Retention & Strict Validation in `facetBoolean` (`facet-boolean.ts`) (#4600, #4607)**: Preserved re-charted `face.surface !== source.surface` candidates even when rotated 3D cylinders pass AABB checks, tightened curved rim tolerances via `min(sagitta, 0.625 * measured)`, and enforced strict validation in `restore()` (scoping the tolerance cap check to `segmentsPerQuarter >= 32`).
  - **Empty-Evaluating Boolean Tool Composition (`part.ts`, `kernel.ts`) (#4262, #4617)**: Allowed `Part.union`/`subtract`/`intersect` tool callbacks whose last appended feature is an empty-evaluating Boolean (`B ∩ C = ∅`) to compose without throwing `SELECTION_ONE`, while keeping no-op callbacks (`q => q`) rejected.
  - **`O(H)` Fast Disjoint Multi-Hole `Part.subtract` (`prismatic-solid.ts`, `part-runtime.ts`) (#4373, #4622)**: Added `tryFastDisjointDifferenceSlab()` for strictly interior disjoint hole rings (`>= 4` holes) and skipped redundant intermediate full-body B-Rep rebuilds/checks, cutting 100-hole `api.part().subtract()` from ~74 s to ~4.88 s (15× faster) with exact volume and strict B-Rep validity.
- **Tessellation, Watertight Verification & Shell Performance (`@barocss/cad`)**:
  - **Micro-Edge Consecutive-Station Area Guard & Area-Aware Watertight Verification (`brep-tessellate.ts`, `watertight-cotessellation.ts`) (#4595, #4607)**: Coarsened short multi-span NURBS micro-edges whenever any consecutive 3-station chord triangle falls below `minTriArea`, filtered weld-collapsed index-degenerate triangles in Stage 3, and checked actual `<= 1e-12 mm²` triangle area in `verifyWatertightCoTessellation`.
  - **Chained Fillet Cylinder Tessellation Sliver-Cascade Guard (`brep-tessellate.ts`) (#4234, #4621)**: Added a sliver-altitude guard (`minAlt = max(2e-5, 2e-6 * maxC)`) in `cylinderTriangles` Rivara bisection, cutting chained top+vertical fillet meshes from 9,298 non-manifold triangles to 578 closed watertight manifold triangles (`nonManifoldEdges: 0`).
  - **Planar Multi-Slab Shell Union Fast Path (`general-shell.ts`) (#4288, #4622)**: Routed planar shell unions with `> 10` wall slabs through strict-gated `booleanPolyhedra` (with automatic `booleanAnalytic` fallback), reducing all-edge chamfered open shell time from 20.7 s (budget overflow) to ~5.76 s while preserving `<= 10`-slab frozen SHA-256 conformance hashes.
- **Structural Frames (`@barocss/cad-frames`)**:
  - **3D Non-Orthogonal `i-beam` Pyramid Truss Joint Bisector Pre-Clip (`part-frame.ts`) (#4428, #4622)**: Attached exact joint bisector half-spaces to `multi: 'order'` / envelope copes and added `subtractWithBisectorFallback()` to pre-clip concave far stubs on tangent line self-touch so all 6 3D pyramid `i-beam` members build cleanly with strict B-Rep validity.

## [0.5.41] - 2026-12-17

### Highlights — Engine Deep QA Batches #55–#57 (10 Core Blend, Shell, Surface, Boolean, Sheet-Metal & Convergent-Mesh P1 Fixes; Zero Open Engine QA P0s)
- **Rolling-Ball Fillet, Variable Fillet & Shell Kernel Fixes (`@barocss/cad`)**:
  - **Per-Stretch Rolling-Ball Refinement for Drafted Multi-Stage Fillets (`rolling-ball.ts`) (#4317, #4593)**: Extended `loftTool` and `contactsOf` with per-patch deviation and contact metrics so `fitRingFillet` refines globally up to `1024` stations and selectively per-stretch beyond `1024`. `draft(10°) + vertical fillet(3) + top fillet(2)` now converges in ~2.2 s with strict B-Rep validity and watertight STL export.
  - **Obtuse Opened-Rim Overhang Guard in Inward Offset Shelling (`offset-cavity.ts`) (#4316, #4593)**: Built an `openedAdjacent` face adjacency map in `thinCheck` permitting untrimmed rim-strip inward offset overhangs `<= t * sin(θ)` where side/fillet walls meet an opened face at obtuse angle `90° + θ` while preserving genuine thin-wall refusals (`draft(5°) + side fillet(3) + top fillet(2) + bottom open shell(1.5)` succeeds in ~8.3 s).
  - **Analytic C2 Curvature-Jump Tangents for Chained Variable Fillets (`math.ts`, `rolling-ball.ts`) (#4344, #4593)**: Added zero-allocation analytic NURBS `curveD1Into`, detected interior G1 junctions with true C2 curvature jumps (`|tFd - unit(leftEnd.t + rightStart.t)| > 1e-7`) in `chainPath` to eliminate the `O(h)` central-difference dip at arc-to-line seams, and placed interior `path.starts` patch breaks on variable-radius fillets (`!chamfer && prof`).
  - **Excessive Shell Wall Thickness Refusal (`region-shell.ts`, `shell-resilient.ts`) (#4591, #4597)**: Rejected shell thicknesses `t >= minDim / 2` with structured `BrepError('INPUT', 'PARAMETER: [WALL_TOO_THIN] ... leaves no hollow inside this body')` when closed shells yield 0 voids or open/planar-slab intersections remove `<= 1e-6 * origVol`, and guarded Route 6 in `shellSolidResilient`.
- **Surface Extension, Analytic Boolean & Sheet-Metal Fixes (`@barocss/cad`, `@barocss/cad-sheet`)**:
  - **Exact 3D Tangent-Plane Corner Mitering in `extendSurfaceSheet` (`trim-extend-surface.ts`) (#4590, #4597)**: Tracked surface normals in `trajectoryAt` and mitered non-coplanar 3D corners (`|n0 × n1| > 1e-4`) along the exact tangent-plane crease intersection line `v = unit(n0 × n1)`, eliminating `0.333 mm` drift and `0.051 mm` Z-oscillation on tapered sheets so `capSurfaceSheet({ mode: 'solid' })` and downstream Booleans succeed.
  - **Symmetric Micro-Tilted Boolean Retry & Face Edge-Derived Self-Touch Tolerance (`analytic-boolean.ts`, `brep-check-geometry.ts`) (#4587, #4597)**: Invoked `tryTightenedMicroGapRetry(true)` on `TOPOLOGY` self-touch with a `1e-11` retry floor, disabled `stitchFreezing` on tightened retries, and derived planar face tolerance in `checkClosedShellEdgeOnFaceSelfTouch` from actual face edge tolerances instead of hardcoded `1e-6`.
  - **Closed-Form Parallel-Axis Cone × Cone / Cone × Cylinder Analytic Cuts & Thin Crescent Confirmation (`analytic-boolean.ts`, `brep-check-geometry.ts`) (#4387, #4604)**: Added exact closed-form parallel-axis Cone × Cone / Cone × Cylinder intersection evaluation in `revolutionCuts` across smooth spans (`y² > (10 * tol)²`) and progressive `[8, 64, 512]` `ringsCross` confirmation with widened high-refinement cusp-sagitta reach, passing all 21 micro-shifted frustum cases (`dx ∈ [1e-4..1.0] mm` × `union`/`difference`/`intersection`).
  - **Cross-Bend Circular & Slot `sheet-flat-cut` → `flatPattern()` Regression Gate (`@barocss/cad-sheet`) (#4588, #4597)**: Locked bend-crossing circular/slot flat-cut unfolding round-trip accuracy behind permanent regression coverage.
- **Convergent-Mesh Watertight Solid Reconstruction (`@barocss/plugin-convergent-mesh`)**:
  - **Exact Partial Torus NURBS & Watertight Solid Reconstruction in `meshToBrep` (`convergent-mesh-brep.ts`) (#4401, #4211, #4604)**: Added `uRange`/`vRange` degree-2 rational partial arc NURBS torus fitting (`convBuildCircleArc`) and `convReconstructWatertightSolid` for watertight input meshes — reconstructing datum-plane-cut partial tori (with planar caps and optional cylindrical holes) via exact analytic CSG (`revolveProfile` + `booleanAnalytic`) and falling back to watertight solid B-Rep reconstruction (`brepFromTriangles`) for multi-face solid meshes (such as spur gears) instead of open disconnected shells.

## [0.5.40] - 2026-12-17

### Highlights — Engine Deep QA Batches #52–#54 (7 Core Sheet-Metal, Direct Modeling, Tessellation, Boolean & Standard Parts P1 Fixes; Zero Open Engine QA P0s)
- **Sheet-Metal Cross-Bend Cut & Forming Flat-Pattern Fixes (`@barocss/cad-sheet`, `@barocss/cad`)**:
  - **Cross-Bend Flat Cut Contour Clamping (`sheet-simultaneous`) (#4330, #4585)**: Removed `±1e-3` overshoot past `[0, b.angleRad]` on bend wedge cutters, removed planar clip-box padding when `spansBend` is true, and carved multi-band contoured radial strips for non-rectangular cross-bend cuts (circle, diamond, polygon) with safe inner-arc / apex fallback.
  - **All 8 Sheet Forming Features in `flatPatternOf` & `flatPatternDxf` (#4292, #4585)**: Extended `SheetFormKind` across all 8 forming features (`louver`, `dimple`, `bridge-lance`, `extruded-hole`, `half-shear`, `lance-tab`, `card-guide`, `gusset`), registered formed faces and 3D footprints onto `sheet.forms` via `withRegisteredSheetForm` (using `frame.uAxis`/`frame.vAxis`), allowed bend form-boundary edges in `imageOf`, and protected outer loops (`loopArea > 0`) in `outline`.
- **Direct Modeling, Watertight Co-Tessellation & Export Mesh Quality (`@barocss/cad`, `@barocss/cad-frames`)**:
  - **Annular Cap Split-Edge Synchronization in `resizeCylindricalFeature` / `directMoveFaces` (#4583, #4586)**: Synchronized adjacent non-cylinder edges whose endpoints belong to moved cylinder vertices across both fast orthogonal-plane and oblique-plane paths, checked bilinear plane expansion, and recomputed coedge pcurves so revolving-ring cylindrical face offsets pass `checkBrep({ strict: true })`.
  - **Multi-Face Interior Chord Collision Resolution in `coTessellateBrepWatertight` (#4584, #4586)**: Detected 4-incident non-manifold interior chord edges formed when distinct adjacent faces independently triangulate across the same curved-arc boundary vertex pair `(u, v)` and split one face's interior diagonal via a Steiner midpoint vertex (preferring planar faces for exact `0 mm` geometry preservation), restoring watertight 2-manifold incidence (`nm = 0`, `chi = 2`) on mitred angle frame members.
  - **Near-Tangent Orthogonal Cylinder Export Tessellation & Figure-8 Pinch Ear-Clipping (`tessellateBrep`) (#4389, #4589)**: Bounded high-CP multi-span NURBS edge subdivision in `edgeParameters` using `brepScale`-relative evaluated chord deviation and asymptotic chord-triangle area (`4 L h / n³ >= minTriArea`), added `requestMultiRingCrossingChordSplits` + exact integer-turn unwrapping in `cylinderTriangles`, and guarded `inEar` against 1–4 ULP drift on coincident figure-8 pinch vertices. Equal-radius orthogonal cylinder near-offset cases (`dy = 0, 1e-6..1e-3 mm`) now pass `validateExportMesh(..., { format: 'stl' })` with `0` open edges, `0` degenerate triangles, and ~1.2k–1.9k triangles.
- **Core Analytic Boolean & Standard Parts (`@barocss/cad`, `@barocss/cad-parts`)**:
  - **Marched-Chain `along` Duplicate Tolerance Alignment (`booleanAnalytic`) (#4206, #4589)**: Checked full marched chains against `Math.max(curveSnapTol, marchTol)` when filtering chains already covered by exact NURBS boundary edges (`along`), preventing ~2e-5 mm drifted duplicate marched cuts from punching 3-edge sliver holes during `mergePieces` on `compressionSpring + spurGear` `Z = 0` coplanar union.
  - **Coaxial Compound Stepped Spur Gears Boolean Regression Gate (#4202, #4589)**: Locked all 6 `booleanAnalytic` / `booleanTolerant` × `union` / `difference` / `intersection` combinations on coaxial stepped spur gears (`Z = 0` coplanar, `Z = 6` crossing) verifying strict validity and algebraic volume conservation.

## [0.5.39] - 2026-12-17

### Highlights — Engine Deep QA Batches #49–#51 (9 Core Boolean, Surface, Sew, SubD, Facet-Boolean & Physics MBD P1 Fixes; Zero Open Engine QA P0s)
- **Core Boolean, Surface & Sew Kernel Fixes (`@barocss/cad`)**:
  - **Freeform NURBS Box-Trim Micro-Overshoot Pruning (`trimSurfaceSheet`) (#4576, #4579)**: Pruned microscopic corner-overshoot detours/hairpins (`<= max(50*tol, 1e-3 mm)` in 3D) whose surrounding macroscopic segments already meet at the corner vertex and filtered microscopic corner-sliver holes when macroscopic division succeeded, restoring strict-valid `outside`/`inside` closed-box trimming on freeform NURBS lofts while preserving macroscopic dangling partial-cut rejection (`#4406`).
  - **Internal Shared Edge-Name Deduplication in `sewBreps` (#4578, #4579)**: Deduplicated preserved internal shared edge names (`uses.length === 2`) via `seenEdgeNames` (`#2`, `#3`, ...) matching face-name deduplication and guarded both against pre-suffixed collisions so sewing 2+ default-id multi-face sheets never fails `assertValidBrep`.
  - **Coplanar Top 3-Way Boolean Union Associativity (`booleanAnalytic`) (#4283, #4579)**: Included cut endpoints `0` and `1` in `PARTLY_OFF_AT` so `cleanCuts` never drops a cut running mostly along an existing boundary edge while extending past a boundary vertex into the face interior, restoring `(A ∪ B) ∪ C = A ∪ (B ∪ C)` associativity (`< 1e-10 mm³` volume parity).
  - **Symmetric Micro-Tilt Planar Coplanarity in `booleanAnalytic` (#4249, #4580)**: Made `mergePieces` plane matching strictly symmetric over combined face extents (`len(cross(A.n, B.n)) * combinedDiag <= tol` plus symmetric interior-point checks at `a.key`/`b.key`) and symmetrized `minParallelPlanarMicroGap`, restoring operand-order commutativity across `1e-6 rad`, `0.0005 rad`, and `0.001 rad` micro-rotated overlapping boxes.
  - **Proactive Near-Coplanar Drift Snapping in `booleanTolerant` (#4333, #4581)**: Executed `coplanar-snapped` proactively before `direct` whenever `near-coplanar-drift` is detected within `nearCoplanarSnapMM` (while immediately propagating `BrepError('INPUT')`), eliminating `1e-5 mm` sliver faces and watertight T-junctions into clean 6-face watertight solids (`tJunctionCount === 0`).
  - **Watertight SubD, Facet-Boolean & Ruled Loft Boolean Regression Gates (#4315, #4308, #4332, #4580, #4581)**: Locked concave L-shaped quad SubD → NURBS watertight tessellation (`closed: true`, `nonManifoldEdges: 0`), faceted torus & cone frustum `facetBoolean` strict edge tolerances across all 3 operations, and ruled loft × box/cylinder `coTessellateBrepWatertight` (`isWatertight: true`, `eulerCharacteristic: 2`) behind permanent kernel tests.
- **Physics MBD Numerical Stability & Input Guards (`@barocss/physics`)**:
  - **Cam-Follower MBD RK4 Spectral Stability & Non-Negative Lift Validation (`simulateCamFollowerMbd`) (#4277, #4580)**: Enforced `segments[i].toLiftMM >= 0` (`RangeError` on base-circle-penetrating negative lift), computed linearized Hertzian contact + spring + damping spectral radius to auto-refine substeps into the explicit RK4 stability region within budget or throw `RangeError` when exceeded, and added an in-loop non-finite divergence guard so `NaN` samples and bogus `maxContactForceN: 0` are never silently returned.

## [0.5.38] - 2026-12-17

### Highlights — Engine Deep QA & Assembly Kernel Batches #46–#48 (14 Security/DoS, Assembly, Surface, Blend, SubD, STEP, CFD & Input-Guard Fixes; 2 P0s + 7 P1s + 5 P2s; Zero Open Engine QA P0s)
- **P0 DoS Hardening & Assembly Kernel Milestone (`@barocss/cad-parts`, `@barocss/cad-model`)**:
  - **Analytic Straight-Leg Clearance & DoS Budget Guards in `hookedSpring` (#4568, #4570)**: Replaced O(M²) straight-leg discretization in `spring.ts` with exact analytic point-to-segment and segment-to-segment distance respecting the `π·a` arc-length exclusion, bounded arc samples (`MAX_HOOKED_ARC_SAMPLES = 256`), and enforced pre-allocation coil/aspect-ratio limits (`MAX_HOOKED_COILS = 256`, `MAX_HOOKED_END_RATIO = 100_000`). Long torsion legs (`[10000, 10000]`) now solve in `< 100 ms`; extreme inputs (`[5e6, 5e6]`, `activeCoils: 1e5`) refuse in `< 1 ms` with `SpringError('PROFILE_BUDGET_EXCEEDED')`.
  - **ASM-02 Official 6-DOF Industrial Robot Assembly & 9-Robot Zero-Interference Gate (#4409, #4570)**: Upgraded `buildRoboticsArmStudioDoc` (`roboticsUrdfIkStress.ts`) from 7 overlapping static bodies (4 interferences, `119,131.8 mm³`) into a real 7-link articulated 6-DOF assembly (`base_link` + 6 `PartInstance`s, 12 `concentric`/`coincident` revolute mates, rated joint limits, demo motion, `0.0000 mm³` interference), phased the meshing spur gears in `gripper.bcad` (`9°`) and `gear-joint.bcad` (`6°`), and locked all 9 official robot assemblies behind a kernel regression gate verifying `solveAssembly`, `checkAssemblyInterference === 0`, FK, URDF, and MJCF.
- **Core Surface, Blend, SubD, Assembly Coupler, STEP & CFD P1 Fixes (`@barocss/cad`, `@barocss/cad-sheet`, `@barocss/cad-cae`)**:
  - **Anti-Parallel Plane–Cylinder Intersection Sign Fix (`trimSurfaceSheet`) (#4557, #4570)**: Fixed `dot(sub(P.o, C.c), C.a) / na` → `dot(sub(P.o, C.c), P.n) / na` in `freeform-surface-utils.ts` so downward-normal (`-Z`) planes cut vertical cylinders at exact height `+z`, restoring exact `outside` (75% area) and `inside` (25% area) box-trimming of curved cylinder sheets.
  - **C0/C1 Interior Knot Avoidance in `checkEdgeContinuity` & SubD→NURBS Torus Conversion (#4569, #4570)**: Added `nudgeOffSingularInteriorKnot` in `surface-diagnostics.ts` across `checkEdgeContinuity`, `projectPointOnSurface`, and `signedOutwardNormalCurvature` so multi-span SubD→NURBS closed torus cages convert and verify cleanly without throwing in `basisD1`/`basisD2`.
  - **2-Span Double-Knot Fillet Torus Exact Analytic Offset (#4572, #4575)**: Added interior singular-knot avoidance in `offset-surface.ts` (`sampleInteriorUV`, `detectTorus`) and tested both U-azimuth and V-azimuth rational weight scaling in exact torus offsetting so full-face offsets of filleted cylinders remain 1 closed solid shell (`exact: true`, `maxDeviationMM: 0`).
  - **Extreme-Scale `filletEdgesResilient` Similarity Normalization (#4573, #4575)**: Made `healPostBooleanFilletChains` sliver filtering strictly scale-proportional (`Math.max(1e-7, 1e-3 * topo.scaleMM)`) and added automatic center+scale normalization inside `filletEdgesResilient` for extreme micro (`0.01 mm`) and macro (`100,000 mm`) solids while preserving `ExtrudedProfileLimits` conformance contracts and exact error codes.
  - **Coupled-Chain Limit Clamping in `solveAssembly` (#4405, #4571)**: Parameterized invertible affine coupler components (`gear`, `rack-pinion`, `screw`, `belt-pulley`) in `mechanical-couplers.ts` to intersect all joint limits onto a common feasible range when `clampLimits: true`, preserving exact transmission ratios and re-evaluating `couplerRecords` / `conflictingCouplers` on the final post-clamp drives.
  - **Lofted Flange STEP Round-Trip Regression Gate (#4320, #4571)**: Locked all 12 `forming × side × seamGap` `sheet-lofted-flange` combinations through `exportStep → importStep → checkBrep({ strict: true })` and volume parity (`relErr < 1e-4`).
  - **D2Q9 Two-Relaxation-Time (TRT) LBM CFD Stabilization & Divergence Guard (#4574, #4575)**: Upgraded `solveLbmCfd2D` (`thermal-cfd.ts`) to TRT (`Λ = 1/4`) with per-step and final finite/subsonic checks so low-viscosity laminar flows (`viscosityLU = 0.004..0.006`, `Re ≈ 224..280`) converge cleanly with 0 `NaN` cells and never mask divergence as `maxSpeedLU: 0`.
- **Cross-Package Input Validation Hardening (`@barocss/cad`, `@barocss/physics`, `@barocss/cad-sheet`, `@barocss/cad-frames`, `@barocss/cad-cae`)**:
  - Completed all 5 P2 NaN/Infinity/negative/inverted input guard checklists (**#4269** STL encoders, **#4270** `querySweptContact`, **#4271** `recommendedCornerReliefSize`, **#4272** `loopArea`/`loopPerimeter`, **#4275** `solveForwardKinematics`/`generateFiveAxisSwarfToolpath`/`analyzeToleranceStackUp1D`/`3D`, PR **#4571**).

## [0.5.37] - 2026-12-17

### Highlights — Engine Deep QA Batches #39–#45 (16 Security/DoS, Kernel, Blend, Surface, IGES, Assembly, Sheet-Metal, CAE & CLI Gate Fixes; 5 P0s + 11 P1s; Zero Open Engine QA P0s)
- **P0 OOM/DoS Hardening, Kernel & Assembly Fixes (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-sheet`)**:
  - **DXF Hatch Scanline/Segment DoS Guard (#4562, #4566)**: Added finite/positive input validation and `MAX_DXF_HATCH_SCANLINES = 20_000` / `MAX_DXF_HATCH_SEGMENTS = 100_000` caps in `dxfHatchLines` (`dxf-writer.ts`), preventing V8 heap OOM on extreme fine-spacing hatch inputs.
  - **Drawing `SegmentGrid` / `TaggedSegmentGrid` Rasterization OOM Guard (#4559, #4566)**: Validated finite positive cell sizes and coordinates in `drawing/collision2d.ts` and `drawing/issues.ts`, routing segments spanning `> 256` cells (or exceeding `100_000` cumulative inserts) to an `oversized` fallback bucket with linear fallback for oversized query AABBs.
  - **Sheet Nesting `nestSheetParts2D` Candidate Grid OOM Guard (#4564, #4567)**: Bounded per-axis candidate grid sampling in `sheet-nesting-relief.ts` to `MAX_NEST_GRID_SAMPLES = 256` per axis with integer loop stepping (`1 ms` on extreme sheet spans).
  - **Tangent Mirror Manifold Split (#4207, #4556)**: In `part-transform.ts`, when `mirror(..., keep: true)` produces an unfused multi-body compound whose halves touch tangentially on the mirror plane (0D vertex pinch or 1D seam line), emitting two independent strict-manifold solid bodies eliminates non-manifold edges (`nonManifoldEdges === 0`) while preserving disjoint compounds and overlapping fused mirrors.
  - **ASM-08 Grounded Endpoint 2-Axis Cylindrical & Universal Joints (#4411, #4556)**: Updated explicit `cylindrical` and `universal` mate grounding guards in `robot/joints.ts` from `.some(grounded)` to `isWorldFixed(a) && isWorldFixed(b)`, enabling a `grounded: true` base instance mated to a free moving child to decompose cleanly into its 2-axis joint chain with per-axis limits, ratings, and FK while continuing to refuse mates between two world-fixed endpoints.
- **Core Kernel Blends, Direct Editing, Surface Offset, Sewing & IGES Interop (`@barocss/cad`)**:
  - **Exact `#N`-Disambiguated Rollover Fillet Support & Upright Corner Finish Remapping (#4551, #4284, #4553)**: Enforced identical analytic carrier + convexity checks in `rollover-fillet.ts` (`resolveCandidateEdges`) and exact 3D curve-triplet remapping in `part-finish.ts` so surviving edges never jump to unrelated faces sharing stripped base names.
  - **Connected Blend-Chain Un-Fillet/Re-Blend & Mitered Chamfer Recognition (#4331, #4554)**: Grouped vertex-adjacent recognized fillets/chamfers into connected components for atomic healing and batch re-blending across `draftPreFilletedWalls`, `directMoveFacesWithAutoReblend`, and `defeatureBrep`, with exact mitered chamfer strip recognition and local envelope healing.
  - **G1-Tangent `offsetSurfaceSheet` Seam Stitching & Exact Torus/Cone Mapping (#4318, #4555, #4565, #4567)**: Added geometric coincidence sharing across adjacent picked faces, exact analytic `torus` and `cone` offset mapping in `offset-surface-sheet.ts`, and closed-shell promotion (`closed: true, kind: 'solid'` when all edges have 2 uses) so G1-tangent walls (cylinder, torus, drafted cone) merge into one connected shell and preserve watertight closed solids.
  - **Exact Clamped Iso-Parametric NURBS Natural Boundaries in IGES Import (#4329, #4555)**: Replaced the 8-segment straight-chord approximation in `iges-general-import.ts` (`buildNaturalBoundaryCurves`) with exact iso-parametric NURBS extraction, midpoint splitting for closed natural boundaries, and connected-component shell partitioning.
  - **`sewBreps` Micro-Edge Tolerance Cap (#4210, #4556)**: Capped automatic `sewBreps` welding tolerance (`bbox * 1e-3`) to at most `0.25 * minEdgeSpan` so sub-`0.015 mm` helical trim edges (e.g. `compressionSpring` unstitch → sew) restore exact watertight solids (`relErr < 1e-14`) without vertex collapse.
- **Sheet-Metal, Wire Harness & CLI Assembly Verification Gate (`@barocss/cad-sheet`, `@barocss/cad-cae`, `@barocss/cad-cli`)**:
  - **Lofted Flange Isometric Triangulation Flat Pattern & Open-Seam Bisector (#4321, #4558)**: Added exact neutral-surface isometric triangulation development (`tryUnfoldLoftedFlange`) in `sheet-flat.ts` and aligned open-seam endpoint normals along the shared bisector in `sheet-lofted-flange.ts` (`12/12` combinations of `forming × side × seamGap` pass strict B-Rep + `flatPatternOf` + `flatPatternDxf`).
  - **Sheet Convert Shell Thickness Candidate Ordering (#4560, #4566)**: Aligned `buildSheetConvert` candidate face-pair sorting in `sheet-convert.ts` with `measureSheetBody` (`a.sep - b.sep || b.overlap - a.overlap`) so shell enclosures select true wall thickness rather than top-rim height.
  - **Wire Harness Tight Connector-Stub Curvature Setback (`buildBrep: true`) (#4561, #4566)**: Added analytic cubic B-spline curvature setback and relaxed-radius retry on tight connector stubs in `geometry-cam/wire-harness.ts` so `routeObstacleAvoidingHarness` with `buildBrep: true` sweeps cleanly without `RangeError` crashes while preserving bulkhead clearance.
  - **CLI Assembly Interference Gate & Probe `NOT_RUN` Surfacing (#4442, #4558)**: Wired world-placed B-Rep interference checking across base + solved `doc.instances` (with revision-keyed snapshot caching and O(1) AABB pre-filtering) into `checkDocument`, failing the gate with `ASSEMBLY_INTERFERENCE` unless explicitly allowed via `allowInterference: true` and surfacing probe errors as `NOT_RUN` (failing under `--strict`).

## [0.5.36] - 2026-12-17

### Highlights — Engine Deep QA Batches #30–#38 (24 Security/DoS, Kernel, Sheet-Metal, Drawing, CAM, FEA, Harness & Physics Fixes; 12 P0s + 12 P1s; Zero Open P0s)
- **P0 OOM / Infinite-Loop / Exponential-Expansion DoS Hardening (12 P0s across `@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-cae`)**:
  - **DXF Underlay Expansion Bomb Guard (#4521, #4524)**: Added `DXF_LIMIT` refusal code and enforced `UNDERLAY_MAX_INSERT_DEPTH=32`, `UNDERLAY_MAX_MINSERT_CELLS=10_000`, `UNDERLAY_MAX_EXPANDED_ENTITIES=100_000`, and integer grid validation in `dxfUnderlay.ts`.
  - **Drawing Hatch, Circle Hatch, PDF/SVG & DXF Arc Bounds (#4525, #4540, #4543, #4531, #4541, #4547)**: Enforced scanline (`20_000`) & mark (`100_000`) caps in `sheetAnnotations.ts` and `svgCircleHatch.ts`, finite + `|t1 - t0| <= 2π` arc guards across `pdf.ts`/`svg.ts`/`dxf.ts`, and O(1) modular angle wrapping in `dxf.ts` (`inTurn`) and `laserCutDxf.ts`.
  - **Voxel Field & FEA Voxelizer Budgets (#4536, #4548, #4538, #4550)**: Added `validateVoxelGrid` (`MAX_VOXEL_AXIS=4096`, `MAX_VOXEL_CELLS=16_000_000`) and buffer length checks in `voxel-field.ts`, and pre-allocation grid (`256`/axis, `250_000` cells) & ray-cast (`50_000_000`) budgets in `voxelizeBrepToHexFeaMesh`.
  - **CAM Toolpath, Z-Map Simulation & Medial Axis Budgets (#4529, #4530, #4539, #4545, #4546, #4534, #4541, #4547)**: Added pre-allocation budgets in `medial-axis-2d.ts`, `geometry-cam/cam-toolpath.ts`, and `wire-harness.ts`; added Liang–Barsky XY stock AABB clipping and interpolation step budgets in `simulateCutZMap`; enforced `toolSampleRings <= 128`, scanline/sample/footprint budgets, and integer loop stepping in `generateSurfaceLaceToolpath3D` and `generatePocketToolpath2D`.
  - **Analytic O(1) Wire Harness Clearance & Arc Subdivision Bounds (#4542, #4547)**: Replaced `Math.ceil(segLen / 1.5)` segment sampling in `routeMultiBranchHarness3D` with exact O(1) analytic `signedSegmentToAabbDist` and capped `arcSegmentsPerBend <= 256`.
- **Core Kernel, Mesh, Interop & Sheet-Metal Fixes (`@barocss/cad`, `@barocss/cad-sheet`)**:
  - **Iterative Cycle/Graph DFS (#4519, #4523, #4524, #4528)**: Converted recursive block/assembly traversals in `dxf-import.ts`, `step-assembly-graph-internal.ts`, `step-assembly.ts`, and `dxf-writer.ts` to iterative 3-color DFS / explicit stacks (12,000+ depth safe).
  - **Micro-Rotated Box-Box Boolean Recovery & Self-Touch Refusal (#4471, #4528)**: Extended `minParallelPlanarMicroGap` on `StitchIncidenceError` for grazing planar-face vertex micro-gaps and wired `edgeOnFaceShellSelfTouchIssue` into `touchChecked` so non-manifold edge-on-face corner-pivoted `difference` refuses cleanly.
  - **Watertight Oblique Cylinder Co-Tessellation & Tangent Mesh Decimation (#4526, #4527, #4531)**: Added Lawson Delaunay flips + collinear sliver elimination in `cylinderTriangles`, refined `verifyWatertightCoTessellation` closed-edge classification, and preserved vertex-disjoint closed manifold weld groups in `decimateMesh`.
  - **Sheet-Metal Path Flange Bend-Relief Ears & Flat Bead Thickness (#4549, #4550)**: Added physical rectangular bend-relief ears at open-chain setback ends in `sheet-path-flange.ts` (`material-inside`/`material-outside`) and inset `flat` open ends by sheet thickness `T` in `sheet-bead.ts` to eliminate coplanar shell self-touches.
- **CAE & Rigid-Body Physics Accuracy (`@barocss/cad-cae`, `@barocss/physics`)**:
  - **MBD RK4 Stability, Pipe Deduplication, Harness Turn Fillet & FEA Box Budgets (#4516, #4517, #4520, #4544, #4524, #4547)**: Added RK4 stability/finiteness checks in `simulateMbdSpringFriction`, consecutive waypoint deduplication & spec validation in `routePipe3D`, exact inscribed turn-angle fillet radius in `routeWireHarness3D`, and pre-allocation division/element/node budgets in `generateHexBoxFeaMesh`/`generateTetBoxFeaMesh`.
  - **Sliding Box SAT Contact Projection & Static-Dynamic Hinge Pivot Coupling (#4532, #4537, #4535, #4538)**: Projected incident box support onto reference box in `boxBox` SAT (eliminating sliding energy blowup), and coupled static/kinematic-dynamic hinge linear velocity & gravity into angular speed via exact pivot angular momentum and Steiner's parallel-axis theorem.

## [0.5.35] - 2026-12-17

### Highlights — Engine Deep QA Batches #26–#29 (20 Security/DoS, Kernel, Assembly, Surface→STEP, CAM, CAE, Interop & Physics Fixes; 7 P0s + 13 P1s)
- **P0 OOM / Infinite-Loop / Exponential-Expansion DoS Hardening (7 P0s across `@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-interop`, `@barocss/cad-cae`)**:
  - **STEP Assembly DAG Expansion Budget (#4504, #4512)**: Added $O(|V|+|E|)$ memoized pre-flight leaf-count, cycle, depth (`64`), and cumulative B-rep (`50,000`) guards in `flattenStepAssemblyBreps`.
  - **IGES Count-Loop DoS Guards (#4514, #4518)**: Bounded declared integer counts against remaining parameter array length across IGES Types 102, 186, 514, 510, 508 (`tupleCount`, `kParamCurves`), and 144 (`n2`) in `importGeneralIGES`.
  - **VRML `DEF/USE` DAG & Nesting Depth Guards (#4503, #4512)**: Added recursion depth (`128`), visited-node (`100,000`), and triangle (`500,000`) budgets in `parseVrmlModel`.
  - **KiCad Text Variable Expansion Bomb Guard (#4508, #4513)**: Replaced unbounded regex loops in `expandKicadTextVariables` with active-stack cycle detection plus output length (`65,536`) and substitution (`4,096`) budgets.
  - **Robot XML Unclosed-Tag Loop & Numeric Entity Guards (#4509, #4513)**: Guarded missing `>` in `parseXml` closing tags (`readUrdf`/`readMjcf`/`readSdf`) and validated Unicode code points (`0..0x10FFFF`, non-surrogate) in `unescape()`.
  - **`printLayers` Layer-Count OOM & Input Guards (#4500, #4512)**: Validated finite non-zero `direction`, positive `layerHeight`, `overhangLimit`, finite mesh coordinates/indices, and `maxLayers` (`100,000`) pre-allocation cap.
  - **URDF Cyclic Joint Graph BFS Guard (#4515, #4518)**: Added `visited` cycle detection in `solveForwardKinematics` and `descendantsOf` (`analyzeRobotSelfCollisionAndTorque`).
- **Core Kernel, Surface→STEP, Mesh & Assembly Accuracy (`@barocss/cad`)**:
  - **Tangent Multi-Body Mesh Welding (#4494, #4507)**: Preserved vertex-disjoint closed 2-manifold components during `prepare()` welding in `mesh-repair.ts` so `diagnoseMesh` reports `closed: true, nonManifoldEdges: 0` on tangent cylinder arrays.
  - **Curved Solid `trimSurfaceSheet` & Exact Area (#4495, #4507)**: Replaced 1-point UV straight-line `triangulatePiece3D` with `tessellateBrep` + exact Van Oosterom–Strackee solid-angle winding number and exact `brepSurfaceArea(brep)` reporting.
  - **`draft -> mirror` Pinch Edge Detection (#4493, #4507)**: Added `checkClosedShellEdgeOnFaceSelfTouch` to `checkBrep({ strict: true })`.
  - **Circular Blend→Sew→STEP Accuracy (#4505, #4512)**: Upgraded `sewBreps` T-junction parameter refinement to 64 golden-section iterations with clamped `sideAt` and aligned `blendSurfaceSheet` periodic spans with a `perSeg=256` arc-length LUT (gaps `< 1e-6 mm` at `R=20..100+ mm`).
  - **Assembly Sweep Anti-Aliasing, Analytic Cylinder Clearance & `mate.kind` Validation (#4396, #4328, #4511, #4507, #4513)**: Replaced 3-point static-pair filter with incommensurable probes (`0..720°` & gear-ratio safe), added chord-sagitta + exact `booleanAnalytic('intersection')` + face-verified parallel-cylinder clearance, and rejected unknown/typo `mate.kind` in `solveAssemblyMates3D`.
  - **3D GCS Degenerate Line Guards (#4502, #4512)**: Guarded zero-length lines in `tangent(line-arc)`, `angle_line_line`, and `angle_line_plane`.
- **CAM, Pressure Vessel & Physics Stability (`@barocss/cad-cae`, `@barocss/physics`)**:
  - **CAM Safety, Acute Offsets & G-Code Sanitization (#4501, #4498, #4497, #4512)**: Enforced `safeZMM > topZMM` / `retractZMM > topZMM`, added circumscribed arc-joins on acute convex offsets in `cam/cam-toolpath.ts`, and validated finite moves/feeds/spindle + sanitized comments in `emitGCode`.
  - **External Pressure Vessel Lamé Collapse Check (#4506, #4512)**: Incorporated `externalPressureMPa` thick-wall Lamé allowable-stress thickness, `asmeMarginFactor`, and yield check into `analyzePressureVessel`.
  - **RK4 Linear Stability Guard (#4510, #4513)**: Enforced explicit RK4 stability bounds and per-step finiteness in `simulateHarmonicOscillatorRk4`.

## [0.5.34] - 2026-12-17

### Highlights — Engine Deep QA Batches #21–#25 (20 Core Kernel, Security/DoS, Assembly, Tessellation, Blend, Interop & CAM Fixes; Zero Open P0s)
- **P0 OOM / Exponential DAG DoS Hardening (`@barocss/cad`)**:
  - **SVG `<use>` Acyclic DAG Bomb Guard (#4472, #4484)**: Added cumulative `maxExpandedNodes` (`100_000`) visit cap in `importSvgAsSketch`, rejecting 1.8 KB exponential `<use>` bombs with `BUDGET` in ~118 ms instead of V8 heap OOM.
  - **Assembly Subassembly DAG Bomb Guard (#4461, #4489)**: Added $O(|V|+|E|)$ memoized pre-flight `countTree` (`maxDepth=64`, `maxFlattenedLeaves=50_000`), `subPrefixes` cap (`8`), `maxAliasEntries`, and $O(1)$ `leafById` lookup in `flattenAssembly`, rejecting 22-level exponential DAGs with `CadAssemblyError(HIERARCHY)` in ~4.5 ms.
  - **Mesh Hole-Fill `area2` Overflow Guard (#4488, #4490)**: Normalized loop coordinates in `minimumArea`, validated DP split indices `i < k < j`, and guarded finite rim densities in `fillHole`, preventing `K=-1` infinite-loop OOM on `1e150` triangles (~4 ms).
- **Assembly Grounding, 3D Mate Convergence & Exact Clearance/Interference (`@barocss/cad`)**:
  - **Internal Drives Inside `fixed: true` Subassemblies (#4395, #4496)**: Preserves local `fixed: true` base parts (or grounds only the first direct part when none is fixed) inside a fixed subassembly without freezing internal `fixed: false` moving parts or child subassemblies.
  - **Obtuse Axis Alignment & Symmetric Saddle Escape (#4327, #4496)**: Upgraded `writeAxisAlign`/`pushAxisAlign` to monotonic half-angle residuals (`2·sin(θ/2)`) plus deterministic SE(3) stationary-point escape in `runLmLoop`, converging 120°/180° `concentric`, 0° `angle`/`perpendicular`, and `d=0` `distance` mates.
  - **Exact Winding-Number & Coplanar-Flush Interference (#4439, #4440, #4489)**: Replaced single rational ray-cast with Van Oosterom–Strackee solid-angle generalized winding number and added scale-invariant coplanar filtering + signed plane-straddling tolerance in `assembly-anchors.ts`.
- **Tessellation, Blend, Boolean & GCS Fixes (`@barocss/cad`)**:
  - **Watertight Sliver Cascade & Multi-Shell Separation (#4468, #4470, #4491, #4474, #4484)**: Added tight `minSliverAlt` floor in `surfaceTriangles` (fixing SubD box and 45° twisted loft × sphere T-junction/degenerate cascades while keeping exact `WormWheel` counts) and per-shell `vertexShellIds` welding + Union-Find checks in `verifyWatertightCoTessellation`.
  - **Re-Split Face Naming, Variable-Fillet Knot Clamping & C0 Normal Guard (#4465, #4466, #4467, #4474)**: Fixed repeated `#1#1`/`#1#2` face collisions in `polyhedral-boolean.ts`, `chainPath().pointAt()` upper binary-search bound in `rolling-ball.ts`, and C0 interior knot normals in `setback-audit.ts`.
  - **2D GCS Curvature Cusp Guard (#4476, #4489)**: Prevented zero-length line / `q1==q0` spline cusp false convergence in `gcs-2d.ts`.
- **Interop & CAM Hardening (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-cae`)**:
  - **DXF, STEP, SVG & 3MF Validation (#4483, #4486, #4485, #4478, #4489, #4490)**: Validated DXF SPLINE knot monotonicity, STEP `<= 0` radii/cone params, overflow-safe SVG huge-arc `1e300` ratios, and 3MF non-finite/Float32-overflow/OOB triangle inputs.
  - **Gouge-Free CAM Islands, Acute Corner Arc-Joins & `safeZMM` Validation (#4473, #4487, #4477, #4484, #4490)**: Wired island clipping into `contour-inside`, added circumscribed circular arc joins on convex acute corners in `offsetPolygonsCCW`, and validated `safeZMM > topZMM` with lateral-rapid gouge flags.

## [0.5.33] - 2026-12-16

### Highlights — Engine Deep QA Batches #13–#20 (52 Core Kernel, Security/DoS, GCS, Surface, Tessellation, Fillet, Sheet, CAE/CAM & Plugin Fixes; `qa:engine` 44/44 PASS)
- **P0 Parser/Exporter DoS & Core Topology Hardening (`@barocss/cad`)**:
  - **IGES, STEP & DXF Exponential Bomb / OOM Guards (#4424, #4426, #4427, #4434, #4453, #4454)**: Added pre-allocation parameter/degree/pole guards for IGES Type 126/128/102 and STEP B-spline `expand()`, cumulative `maxExpandedEntities` cap (`100,000`) for DXF `INSERT` DAGs (~19 ms refusal), cumulative curve-visit/expanded-curve caps for IGES Type 102 composite curve DAGs (~21 ms refusal), and $O(|V|+|E|)$ bottom-up memoized `exportStepAssembly` validation property aggregation (`2^22` DAG ~40 ms instead of CPU hang).
  - **Planar-Cap & Fillet Lens Sliver Hardening (#4394, #4423 Batch #13)**: Fixed P0 planar-cap/fillet lens sliver topology plus 7 P1/P2 fixes across 3MF watertightness (#4403), IGES NaN guard (#4399), `healBrep` tolerance (#4390), multi-segment sheet bends (#4385), 4-way mold side-cores (#4397), stepped parting risers (#4400), and coded NURBS errors (#4383).
  - **STEP Large `EDGE_LOOP` Stack-Overflow Guard (#4462)**: Replaced `Math.min`/`Math.max` argument spreads in `surfaceFor` and `sweptPatch` with stack-safe loops.
- **2D & 3D Geometric Constraint Solver (`@barocss/cad`)**:
  - **Exact Quotient-Rule Jacobians, Stationary Escapes & Coincident-Pair Perturbations (#4337, #4354, #4445, #4446, #4455, #4456, #4458, #4459, #4460)**: Added exact denominator derivatives to 2D `parallel`/`perpendicular`/`tangent-*-spline`, 3D non-coplanar Fibonacci-sphere `d=0` nudges and saddle escapes, `includeZeroTerms` + jittered `decomposeEffectiveComponents` connectivity, `tangent-arc-arc` `d=0` nudges, `q1==q0` spline cusp guards across 2D/3D, and 3D `escapeStationary` for `parallel`/`perpendicular`/`arc3d_radius`.
- **Surface, Loft, Isocline, Boolean, Fillet, Shell & Watertight Tessellation (`@barocss/cad`)**:
  - **Surface Loft, Trim & Isocline Fixes (#4406, #4407, #4421, #4425, #4436, #4437, #4367)**: Fixed 180° torus-loft flips via Newell parallel transport, closed periodic loft outward orientation (`brepMassProperties`), 3-section ruled loft per-span splitting (201k → compact watertight mesh), chained trim/extend unique IDs, dangling-cut refusal, and upgraded `surfaceIsoclines` to Barry-Goldman Centripetal Catmull-Rom ($\alpha=0.5$) fixing 360° sphere diagonal `[1,1,1]`/`[1,1,0]` splits.
  - **Watertight Tessellation, Collinear Slivers, Multi-Edge Lunes & Boolean Cleanup (#4368, #4362, #4372, #4420, #4422, #4432, #4376)**: Added planar collinear-sliver diagonal flips (`[9900,9900,9900]` `holes=0`), multi-edge lune midpoint sampling (`dx=19.99` sphere lens `nonManifoldEdges=0`), triangle-opposite T-junction false-positive fix, 0-volume spur-shell drop, multi-component `facet-boolean` `planarOf`, and Newell ear-clip `readObj`.
  - **Fillet, Shell & Part Guards (#4404, #4431, #4433, #4358, #4334, #4311, #4312)**: Fixed variable-radius `overflow: 'none'` silent cliff roll-over, open-edge-aligned `perFaceShell` slabs + annular fillet sectors, proportional `hollowOf` padding, `surfaceSeedGrid` endpoint clamping, setback refusal/IDs, micro-hole refusal, and overflow-safe DXF bulge parsing.
- **Sheet Metal, CAE/CAM & Lattice Plugins (`@barocss/cad-sheet`, `@barocss/cad-cae`, `@barocss/plugin-lattice-3mf`)**:
  - **Non-Convex Sheet Blanks (#4438)**: Replaced global convex half-space check with exact local coedge dihedral convexity across `sheetFlange`, `sheetHem`, `sheetJog`, `sheetBend`, and `sheetSegmentedFlange`.
  - **FEA Shear/Hourglass Locking, Weld Bending & Gouge-Free 2.5D/3D CAM (#4339, #4340, #4347, #4371, #4441)**: Added rotationally-invariant ANS-SRI (`structural-fea`) and H8-QM6 incompatible modes (`modal-buckling-fea`), collinear weld bending projection, multi-loop self-intersection-free offsets, mutual island/outer finish clipping, `contour-inside`/`contour-outside` `gougeFree` verification, and exact ball/bull-nose 3D surface lace footprints.
  - **TPMS Volume Fraction (#4374)**: Computes `estimatedVolumeFraction` from exact watertight mesh signed volume.

## [0.5.32] - 2026-12-16

### Highlights — Engine Deep QA Batches #7–#12 (57 Core Kernel, Boolean, Tessellation, NURBS, Assembly, Parts, Interop, CAE & Plugin Fixes; `qa:engine` 44/44 PASS)
- **P0 Core Kernel Stability & Analytic Geometry (`@barocss/cad`)**:
  - **Near-Tangent Cylinder Tessellation OOM (#4386)**: Measures evaluated-curve turning in `edgeParameters` to eliminate Gibbs-ringing oversampling (326 samples on 44 nm edges), lifts seam-free cylinder loops onto the universal cover `(r·θ, v)`, and bounds Rivara LEPP bisection (`OOM → 748 + 752 tris, 415 ms`, exact analytic area/volume).
  - **500-Part Assembly Stress-Gate & Movable Subassembly Grounding (#4388, #4319)**: Demotes subassembly-local `fixed: true` parts only when their non-fixed subassembly participates in an ancestor-level cross-boundary mate (`stress-gate.mjs`: `117.5 ms < 1500 ms`, `0` interferences).
  - **360° Revolved Sphere Shell & Multi-Lump Shelling (#4364, #4366)**: Disambiguates equal angular gaps on 2-hemisphere `revolveProfile` spheres via interior midpoint angle and supports shelling multi-lump B-Reps (`body.bodies.length > 1`).
  - **Polyhedral Boolean Micro-Edge Collapse & Prismatic ULP Sliver Filter (#4377, #4313)**: Collapses sub-picometer (`<= 1e-12 * maxCoord`) twin vertices via 27-neighbor hashing before topology build and drops detached IEEE-754 ULP dust slabs when non-degenerate slabs exist.
  - **Sphere Boolean, O(N) Lineage/Soak & Strict Invariants (#4322 Batch #7)**: Fixed P0 sphere boolean stability, O(N) lineage/soak scaling, and strict STEP/SubD bounds across 12 issues.
- **Surface, NURBS, Sewing, Shell, Offset & Direct Modeling (`@barocss/cad`)**:
  - **Periodic NURBS Torus Thickening (#4391, #4359 Batch #8)**: Wraps central finite differences around periodic C0 interior seams (`0.25, 0.5, 0.75`) and shares seam vertex indices (`grid=20,40 × normal/reverse/both` strict valid, 2 closed shells).
  - **Boundary T-Junction Sewing & Exact Seam Gap Tolerance (#4379, #4381)**: Splits boundary T-junctions across open sheets via exact knot insertion (`splitCurveAtParameter`) while preserving 4-quadrant C2 blend surfaces, and records true observed seam gaps.
  - **Offset Cavity OOM, NURBS Least-Squares Knots, Class-A Curvature, Resilient Shell SSI Budget, Boundary Fill & B-Rep Healing (#4357, #4360, #4346, #4345, #4336, #4324)**: Fixed thin-check spatial hash OOM, De Boor Eq. (9.8) knot averaging for `fitClampedCurve`, shear-invariant conormal Class-A curvature, tangent SSI time budgets, non-manifold edge-pinch refusal, and post-stitch vertex welding.
  - **Twisted Bilinear NURBS, Multi-Face Split Line, Zero-Volume Cap, Filleted Offset-Face & Breakthrough Guard (#4343, #4353, #4326, #4349, #4365, #4323)**: Fixed direct modeling, split-line ID regeneration, blind-pocket breakthrough refusal (`[TRANSFORM_FACE_INVALID]`), and null/empty clearance guards.
  - **GCS 2D Arc DoF & DXF Mirrored Block Scales (#4378, #4369)**: Aligns `analyzeGcsDofNullspace` with implicit arc endpoint-radius constraints and preserves independent `(scaleX, scaleY)` on mirrored DXF `INSERT` blocks.
- **Parts, CAE/CAM, Interop, Sheet, Frames & Plugins (`@barocss/cad-parts`, `@barocss/cad-cae`, `@barocss/cad-interop`, `@barocss/cad-sheet`, `@barocss/cad-frames`, `@barocss/plugin-*`)**:
  - **Spur Gear Involute Base-Circle Poles (#4384)**: Eliminates degenerate `P1 === P0` involute flank poles at `t = 0` so downstream `booleanAnalytic` cuts succeed with `< 1e-5 mm` flank deviation (`316/316` parts tests PASS).
  - **CAE & 5-Axis CAM Accuracy (#4392, #4370, #4375)**: Clamps bolted-joint member clamp load to `0` and transfers 100% axial load to bolt post-separation, unwraps 5-axis swarf C-axis smoothly across `+Y` branch cuts and vertical poles, and validates pressure vessel `geometry` inputs.
  - **Associative Drawing Optional Title Block (#4363)**: Supports omitted/undefined `titleBlock` across `buildDrawingSheet`, SVG, and DXF exporters.
  - **Mold Undercut Side-Bores, 3MF 27-Neighbor Welding, VCarve Multi-Shell, Sheet Cut Angle & Frame Mitre (#4355, #4380, #4359, #4361)**: Fixed dual-occluded horizontal cylindrical side-hole undercut detection, 3MF vertex welding, and manufacturing plugin edge cases.

## [0.5.31] - 2026-12-16

### Highlights — Engine Deep QA Batches #1–#6 (53 Core Kernel, Sheet, CAE/CAM, SubD & Mesh Fixes; `qa:engine` 44/44 PASS)
- **Core B-Rep, Boolean, Shell, Hole, Vent & Knurl (`@barocss/cad`)**:
  - **Extrude Sliver Guard (#4241, P0)**: Refuses degenerate sliver extrusions (`|h| < 1e-6 mm`) with `PARAMETER` while preserving valid `1e-6 mm` solids.
  - **Tangent Inner-Hole Pinch & Vent Relief (#4216, #4196)**: Detects externally tangent inner holes in `prismatic-solid.ts` while preserving the D195 crescent and automatically relieving 0-mm vent-to-hole pinches in `part-enclosure.ts`.
  - **Face Knurl Performance & Sliver Elimination (`barocss/cad-studio#582`)**: Pre-cuts an analytic 3-face annular recess before unioning the knurl sleeve, eliminating 622 chord-cylinder slivers and accelerating Diamond 24T **9.4x (`7.16 s → 0.76 s`)**.
  - **Hole Over-Cut & Shell Open-All Refusals (#4199, #4250)**: `evaluateCadPart` refuses holes consuming or splitting solids (`HOLE_SIZE`); `shell` refuses opening all faces (`PARAMETER`) instead of returning empty outputs.
  - **Part Facade Incremental Memoization (#4223)**: Added bounded 24-entry LRU snapshot caching backed by incremental `reevaluate` in `api/core.ts` plus `WeakMap` selection caching (6-hole chain in `~55 ms`).
  - **SubD ↔ NURBS Bridge & Cage Validation (#4218, #4219)**: `convertSubdToMinimalNurbsBrep` normalizes flat positions and crease pairs from `brepToSubdCage`, falls back cleanly from T-junction strip merges, and rejects non-manifold edges, duplicate face vertices, and inconsistent winding.
  - **Watertight `decimateMesh` (#4214)**: Rejects `NaN`/OOB inputs with `BarocssError('INVALID_INPUT')` and welds exact-coordinate duplicate vertices (e.g. per-face `tessellateBrep` seams) so filleted solids decimate with `0` holes.
  - **Transform, Unstitch, GCS 2D, Assembly Interference & Point-Cloud Guards (#4204, #4209, #4212, #4215, #4242, #4247, #4264, #4265)**: Coplanar partial overlap detection in `measurePreparedClearance`, `NaN`/degenerate line/negative radius rejection in `solveGcs2D`, `solveAssemblyMates3D`, `transformBrep`, `unstitchSurfaceSheet`, and point-cloud octree/bounds.
- **Sheet Metal, Parts, Physics, Container, Interop & Plugins (`@barocss/cad-sheet`, `@barocss/cad-parts`, `@barocss/physics`, `@barocss/cad-model`, `@barocss/cad-interop`, `@barocss/plugin-*`)**:
  - **Sheet Metal C0 Knot Guard, Bend Validation & Nesting/Mapping Guards (#4197, #4251, #4260, #4261, #4225)**: Eliminates C0 interior knot derivative crashes on `Sheet Convert → Flange`, validates `bendAllowance`/`outsideSetback`/`bendDeduction` while preserving `>=180°` hem `NaN`, guards `mapFlatPointToFolded`/`mapFoldedPointToFlat` and nested DXF/SVG/sequence inputs.
  - **`.bcad` Container Cache Round-Trip (`#4244`, `barocss/cad-studio#560`)**: Validates and round-trips `docJson` before `resolveEncodeExtras` while preserving `WeakMap` plugin entries.
  - **Parts, Physics, Interop & Plugins (#4203, #4205, #4220, #4226, #4227, #4228, #4240, #4259, #4263)**: Fixed `sprocket` `tipDiameter`, `internalGear` `module`, `camLaw` `u`, `buildContactStopBvh`/`minDistanceBetweenBvhs`, `analyzeGlbUvQuality`, `analyzeAmPrintability`/`analyzeAmManifoldAndSupports`, and `BarocssError` argument order in `plugin-vcarve-text` and `plugin-ai-diff`.
- **CAE, FEA & CAM Safety Guards (`@barocss/cad-cae`, #4229–#4239, #4245, #4252–#4258, #4266)**:
  - Comprehensive input/safety guards across 2.5D CAM (`profile`/`pocket`/`drill` tool diameter & `safeZ >= topZ`), 3D FEA mesh & solver, space frame, thermal conduction, modal/buckling, Hertzian contact, conformal LSCM unwrap, URDF IK, geodesic field, 5-axis kinematics, 4-bar linkage, mold parting, reverse-engineering plane/sphere fit, Welzl bounding sphere, Kabsch/ICP registration, and S-curve motion planner.
- **Engine QA Harness & Fuzzer (#4221, #4246)**: Strict command override validation in `scripts/qa-engine.mjs` (`44/44 PASS`) and `{ t }` shell option fix in `fuzz-kernel.mjs`.

## [0.5.30] - 2026-12-16

### Fixed
- **Shell (`@barocss/cad`, #4189)**: Refuse revolved, partial-revolved, prismatic open-side, and general B-Rep shells when wall thickness leaves no interior hollow (`PARAMETER` / `SHELL_NO_HOLLOW`) instead of silently returning the unchanged solid.
- **Hole (`@barocss/cad-model`, #4190)**: Refuse oversized holes in `commands.ts` and `commandRegistry.ts` when they remove the entire solid or split a connected solid into disconnected pieces (`HOLE_SIZE`).
- **2D Drawing (`@barocss/cad-model`, #4192)**: Keep Section A-A cutting-plane arrows and labels clear of placed view dimensions.
- **Boolean Subtract (`@barocss/cad-model`, barocss/cad-studio#531)**: Refuse disjoint Subtract (`difference`) operations that cut zero volume instead of silently removing the tool body.

## [0.5.29] - 2026-12-15

### Fixed
- **Freeform Surface Trim (`@barocss/cad`)**: Increased trimmed intersection curve NURBS fit sampling (`nFit: 25 → 33`) and surface-deviation edge tolerance sampling (`nCheck: 16 → 32..64`) so extended rectangular `Surface Loft → Extend → Trim` operations pass strict tessellation across sharp loft corners (#4182, #4183).
- **Parametric Linear Pattern Separate Bodies (`@barocss/cad-model`)**: Preserved a single parametric, re-editable `linear-pattern` node in History when `result: 'separate'` is selected instead of cloning upstream feature trees (#4180, #4181).

## [0.5.27] - 2026-12-15

### Highlights — `sewBreps` Inward-First Shell & Strict Tolerance Hardening, Empty/Tangent Boolean `Intersect` Refusal & Extrude `Join/New/Cut` / Face-Pocket Default (Zero Open P1 Issues)
- **`sewBreps` Inward-First Shell Orientation & Strict B-Rep Tolerance Cap (`@barocss/cad`, `@barocss/cad-model`, `#4176`, PR #4178)**:
  - Wrapped `brepMassProperties` orientation evaluation in `posVol(candidate)` so inward-first shells (e.g. after `reverse-surface` or arbitrary pick order) flip cleanly outward instead of throwing `SOLID_MASS`, while still rejecting zero-volume shells.
  - Separated search weld budget `tol` from resulting `brepTol = req.tolerance ?? Math.min(tol, Math.max(maxInputTol, maxObservedGap * 2))` via `weldTrack` + `maxGap[i]` so strict `checkBrep({ strict: true })` and STEP export pass across arbitrary scales (`> 50 mm` thickened 8-face L-bends through `Unstitch → Reverse → Sew`).
- **Empty & Tangent Boolean `Intersect` Refusal (`@barocss/cad-model`, `#4169`, PR #4175)**:
  - Added live `steps` overlap feedback and post-eval refusal (`!evaluated.ok`, missing result body, or zero-volume slivers `!(hit.volume > 1e-9)`) across `commands.ts`, `profileCommands.ts` (`combine(..., 'intersect')`), and `commandRegistry.ts` (`boolean`, `applyBooleanOperation`, native `extrude`), preventing silent 0-body wipes on tangent/disjoint solids (e.g. tangent `R=8` cylinders at `X=±8`).
- **Extrude `Join / New / Cut` on Overlapping Sketches & Face-Hosted Pocket Default (`@barocss/cad-model`, `#4171`, `#4172`, PR #4177)**:
  - Added `overlappingSolidOf(ctx, node)` and `extrudeCutSign` (+ `throughDepth`/`handles` alignment) in `profileCommands.ts` so unanchored sketches overlapping an existing solid expose `Operation (Join to body / New body / Cut from body)` and cut directly into the target body.
  - Added `isFacePocketSketch(ctx, p, base)` so user-drawn sketches strictly inside a coplanar planar host face default to `'cut'` while direct face pulls, overhangs, and full-face sketches retain `'join'`.

## [0.5.26] - 2026-12-15

### Highlights — Exact Trim/Hole-Preserving Sew (`sewBreps`), Disjoint Boolean Guards, First-Class `CpuSoftwareRenderer` + Double-Sided Open-Surface Parity, Lofted Surface Offset/Trim/Split-Face & WASM Plugin Sandbox Hardening (Zero Open Bug Issues)
- **Exact Trim & Hole-Loop Preservation in `sewBreps` & Associative Sheet `sew` Targets (`@barocss/cad`, `@barocss/cad-model`, `#4158`, `#4159`, PR #4165)**:
  - Added `sewBreps(req: SewBrepsRequest): Brep` preserving every face's exact outer & inner trim loops (through-holes, curved trims), internal stitched edges, parameterization-compatible pcurves, analytic descriptors, colors, and face names with BFS shell orientation, outward volume orientation, and strict `assertValidBrep`.
  - Added associative `targets?: readonly string[]` to `kind: 'sew'` in `@barocss/cad` and `sewCommand.ts` in `@barocss/cad-model`, made `sew` a conditional body root in `featureNodeRegistry.ts` with `leafBodies` target consumption (`doc.outputs` cleanly restores `1 solid` on `Unstitch → Sew` of holed solids), and tightened target-mode `sewNodeProblem` validation while keeping `@barocss/cad/api#part <= 1250 KB` gz.
- **Disjoint Boolean `Union`/`Join` Refusal & Multi-Piece Compound Body Warnings (`@barocss/cad-model`, `#4163`, PR #4167)**:
  - Added `boundsTouchOrOverlap3D` (`1e-4` mm flush tolerance) and `areBodyBoundsConnected` BFS checks in `union.available`/`union.build`, post-eval `(merged.pieces ?? 1) > 1` `VALUE` refusals on `union`, `combine(..., 'join')`, and `commandRegistry` `boolean`, and explicit `warning: true` body notes on `o.bodyCount > 1` compound bodies pointing pattern features to `Result: "Separate bodies"`.
- **First-Class `CpuSoftwareRenderer`, WebGL2 Context Restore, PBR Forwarding & Double-Sided Open-Surface Parity (`@barocss/viewer`, `@barocss/cad-react`, `#4146`, `#4147`, PRs #4154, #4168)**:
  - Promoted `CpuSoftwareRenderer` to a first-class headless/CPU backend with WebGL2 context restore and PBR `SurfaceMaterialBinding` forwarding.
  - Aligned `CpuSoftwareRenderer.pickFace()`/`intersectRayTriangle()` with `renderToBuffer()` via `cullBackfaces = mesh.doubleSided === false` and fixed `fallback-presenter.ts` `projectMeshTriangles()` (`if (cullBackfaces && !mesh.doubleSided)`) so open surfaces render and raycast-pick cleanly from both front and back views across CPU, 2D canvas, and SVG fallbacks.
- **Exact Lofted `offset-surface`, NURBS Plane `trim-surface`, Open-Sheet `split-face` & `extend-surface` `expect` (`@barocss/cad`, `@barocss/cad-model`, `#4157`, PRs #4157, #4164)**:
  - Fixed lofted `offset-surface` (outward & inward), NURBS plane `trim-surface`, open-sheet `split-face`, and edge-picked `extend-surface` `expect` semantics, locked by Surface Chain 7 end-to-end regression tests.
- **Sandboxed WASM Plugin Runtime Security Hardening (`@barocss/plugin-runtime`, `#4160`, `#4161`, `#4162`, PR #4166)**:
  - Metered non-terminating post-`end (0x0b)` WASM straight-line instructions while preserving value stacks, enforced fail-closed top-level forbidden-key checks (`depth > 32`), `isBuiltinNodeKind` + `requiredGroupForNodeKind` permission checks, `kind` mutation blocking, collision-safe host `nextFeatureId`, and rejected absolute POSIX/Windows/UNC paths (`'/'`, `'\\\\'`, `'/etc'`, `'C:/temp'`, leading-space paths) in `normalizeAllowedDir` & `isRelativePathWithinAllowedDirs`.
- **Model Graph, CAE Convergence & Mold-Plastics Input Hardening (`@barocss/cad-model`, `@barocss/cad-cae`, `@barocss/plugin-mold-plastics`, `#4145`, `#4148`, `#4149`, `#4150`, `#4151`, `#4153`, PRs #4155, #4156)**:
  - Completed `renumber`/`graph` reference traversal, isolation precedence, CAE convergence fail-closed guards, 6-chain surface verification matrix, and runtime input guards on mold-plastics `snap-fit`, `mounting-boss`, and `rib-network`.

## [0.5.25] - 2026-12-15

### Highlights — Coplanar Split-Line Edge Deformation, Zero-TTF Vector Font, Pure-TS SVG Import, Sandboxed WASM Plugin Runtime, 5-State Evidence Vocabulary, Opt-in FEA/Thermal Convergence & DSL-Free 20-Package MIT Diet (Zero Open Bug Issues)
- **Coplanar Split-Line Edge Deformation & 100% Interactive Command Parity (`@barocss/cad`, `@barocss/cad-model`, PR #4141)**:
  - Implemented exact analytic coplanar split-line edge deformation (`isCoplanarSplitEdge`, `deformCoplanarSplitEdge`) in `directMoveEdges` across `translate` (pitched ridge / V-valley / asymmetric ridge / in-plane seam shift), `slide` (in-plane seam slide with boundary collapse guards), and `tilt` (far-edge hinge & explicit split-edge hinge), plus `solvePlanarVertex` coplanar split-vertex projection in `transformFaceBrep` and symmetric `classifyEdgeDrag` smooth-edge bounds.
  - Registered first-class interactive `direct-move-edge`, `rail-revolve` (with Inspector `editFields`), and standalone `worm-wheel` commands with `COMMAND_DOCS` parity.
- **Built-in MIT Single-Stroke Vector Font, Single-Line/Skeleton Text & CAM Engraving (`@barocss/cad-model`, `#3753`, `#4113`, `#4121`, PRs #4109, #4117, #4123)**:
  - Added zero-TTF built-in engineering stroke font `'cad-sans-single'` (95 ASCII + 12 technical symbols), `'outline' | 'single-line' | 'skeleton'` styles across `part.text`, `part.textRelief`, `explodeTextNodeInDoc`, and CAM follow-line engraving (`extractTextEngravingPaths` resolving live planar face height and deduplicating closing vertices on closed strokes).
- **Pure-TS SVG Importer to Native Editable CAD Sketches (`@barocss/cad-model`, `@barocss/cad-cli`, `#3752`, `#4110`, `#4107`, PRs #4102, #4124)**:
  - Added pure-TS SVG path/shape importer converting SVG `<path>`, `<rect>`, `<circle>`, `<ellipse>`, `<polygon>`, `<polyline>`, `<line>` (including exact W3C rotated elliptical arcs) directly into native editable CAD sketch loops, plus multi-body inline MCP STL export.
- **Typed Pipe/Sweep Chain Ops, DN/Schedule Binding & Tee Branching (`@barocss/cad-model`, `#3678`, `#4118`, PRs #4112, #4126)**:
  - Added typed `sweep.path` chain operations (`appendStraight`, `appendBend`, `insertStep`, `deleteStep`, `splitStep`, `bindSweepSpec`), `STANDARD_PIPE_SPECS` DN/Schedule binding, fitting metadata, tee branching, and automatic child `parentBranch.stepIndex` synchronization.
- **Sandboxed WASM Plugin Runtime (`@barocss/plugin-runtime`, `@barocss/cad-cli`, `#3873`, `#4115`, `#4120`, `#4114`, PRs #4106, #4122)**:
  - Added `@barocss/plugin-runtime` (20th MIT package) with content-hash approval, fuel metering (including WASM bulk memory/table op metering), memory caps, atomic scratch transactions, CLI/MCP `plugin inspect|install|run`, symlink-safe `file:read`, and small-flange bolt-circle guards.
- **5-State Evidence Vocabulary, Gate/Coverage Separation & Hash-Bound Reports (`@barocss/cad`, `@barocss/cad-cli`, `#3705`, `#4135`, PRs #4116, #4140)**:
  - Added pure-TS `PASS | FAIL | SKIP | ERROR | NOT_RUN` evidence vocabulary, fail-closed unobserved-`PASS` & status-promotion guards, Gate vs Coverage separation with 4-kind gap taxonomy, SHA-256 hash-bound stale report invalidation, `barocss-cad check --strict`, and aligned hard vs soft requirement failure semantics.
- **Opt-in FEA & Thermal Mesh Convergence Sweep with Richardson GCI (`@barocss/cad-cae`, `@barocss/cad-cli`, `#3729`, `#4127`, `#4128`, `#4134`, `#4142`, `#4143`, PRs #4125, #4129, #4138, #4144)**:
  - Added opt-in FEA and thermal mesh convergence sweeps with Richardson extrapolation / GCI, strictly sub-voxel FEA boundary plane selection tolerance (`< 0.5 * spacing` down to `0.15 mm`), fail-closed `RangeError` input guards across all 4 convergence entrypoints, structured `THERMAL_CONVERGENCE_FAILED` CLI refusals, and CLT / plate-girder shear finite domain guards.
- **Deterministic Export Contract, GLB UV Unwrap & Viewer/Sketch Polish (`@barocss/cad`, `@barocss/cad-interop`, `@barocss/gpu`, `@barocss/viewer`, `#4066`, `#4068`, `#4069`, `#4100`, `#4103`, `#4131`, `#4137`, PRs #4095, #4098, #4101, #4105, #4133, #4139)**:
  - Added deterministic export contract & post-tessellation mesh validation, GLB `TEXCOORD_0` UV unwrap/atlas + distortion/overlap report + document PBR mapping, GCS-3D antipodal angle escape, explicit orthographic `orthoHalfHeight` sync onto `@barocss/gpu` Camera, `activeDeviceId` sync across 6-DoF HID/OpenAxis lifecycle, and OpenAxis `error` status preservation across WebSocket `close`.
- **DSL-Free 20-Package MIT Architecture Diet (`@barocss/gpu`, `@barocss/viewer`, `@barocss/cad-model`, PRs #4132, #4136)**:
  - Removed the `@barocss/cad-lang` / `.codecad` DSL package and the `@shader` / `@material` / `@scene` CSS text language while preserving 100% of WebGPU CAD rendering (plain-TS `SurfaceMaterialBinding`), PBR `Appearance`/`RenderLight` rendering, and saving `-17.3 KB` gz in `@barocss/viewer` and `@barocss/cad-react/sdk#worker-app`.

## [0.5.24] - 2026-12-15

### Highlights — 10 Major Core CAD, Assembly, Drawing, Inspection, 6-DoF & Trusted-Cache Features + Full QA/Security Hardening (30 PRs, Zero Open Bug Issues)
- **Cross-Component Published Elements & Associative Skeleton Modeling (`@barocss/cad-model`, `#3894`, `#4040`, `#4089`, PRs #4029, #4046, #4094)**:
  - Added cross-component `publishedElements` and associative `derive_sketch` skeleton modeling with strict plane exclusivity, internal assembly target guards, `FORBIDDEN_KEYS` sanitization, persisted `sourceOccurrence` poses across `.bcad` round-trips, and root `'self'` → `'base'` normalization in `collectAssemblyPublishedElements` & `validateDocumentFrameIsolation`.
- **Physical Contact-Sets Stop Solver, Cam-Follower Sweep & Motion CAE Load Cases (`@barocss/cad-model`, `@barocss/cad-cae`, `@barocss/cad-cli`, `#3862`, `#4041`, `#4051`, PRs #4031, #4050, #4053)**:
  - Added physical contact-sets stop solver, cam-follower sweep, and motion-derived CAE load cases with `instancePatterns` count caps, hidden occurrence filtering, finite mesh/loadSelection/momentNMM force-couple checks, and fatigue overflow guards.
- **Linked Sub-Assembly Per-Occurrence Configurations, Mirrors & Timeline-Safe Relink (`@barocss/cad-model`, `@barocss/cad-cli`, `#3870`, `#4049`, PRs #4035, #4061)**:
  - Added per-occurrence configuration binding for linked sub-assemblies, mirror handling (`RELINK_MIRROR_BROKEN` guard on handed sub-assembly mirror), orphaned `linkedDesigns` pruning after pattern/mirror relink, and `frameIsolation`-keyed `FaceTable` caching.
- **Per-View Drawing State Binding, ISO 128 Phantom Overlays, Exploded Views with Trails & Named Display States (`@barocss/cad-model`, `@barocss/cad-projection`, `#3890`, `#4055`, `#4056`, `#4057`, PRs #4048, #4059, #4072)**:
  - Added per-view drawing state binding (`viewStates`), ISO 128 phantom overlays for moved assembly positions (excluding stationary nested sub-assembly children), exploded views with trails, named Display States with isolation stack and derived-config `parentId` inheritance, and `mergeSheet` `viewState` inheritance preservation.
- **Non-Destructive Manufacturing Setups, Sacrificial Bridges, 3MF Modifier Volumes & 3D PMI Callouts (`@barocss/cad-model`, `@barocss/cad-interop`, `#3901`, `#4060`, PRs #4047, #4075)**:
  - Added non-destructive `manufacturingSetups`, 1-layer FDM sacrificial bridges, 3MF modifier volumes, and 3D PMI callouts with finite vector validation guards against `TypeError`/`NaN`.
- **Trusted Lossless Geometry Cache, Local Body Store & Isolated Plugin Namespace Containers (`@barocss/cad-model`, `@barocss/cad-cli`, `#3869`, `#4073`, `#4074`, PRs #4052, #4080)**:
  - Added warm lossless exact B-Rep geometry caching (`cache: 'embedded' | 'store'`), content-addressed disk store (`FileSystemTrustedCacheStore`), and isolated `plugins/<plugin-id>/` container namespaces with zero core JSON schema pollution.
  - Hardened MCP `save_with_cache` & `inspect_trusted_cache` to keep omitted `cacheDir` strictly inside `--workspace` / `allowedDirs` (`barocss-cad-cache`, never escaping to host `~/.barocss-cad/cache`) and enforced upfront `16 MiB` entry / `256` entries-per-doc / `64 MiB` total caps plus strict RFC 4648 Base64 validation in `plugin_namespace_data`.
- **Surface-Sampling 3D Body Comparison & Deviation Region Analysis (`@barocss/cad`, `@barocss/cad-cli`, `#3860`, PR #4062)**:
  - Added `compareBodies` with BVH-accelerated bidirectional surface deviation sampling, area-weighted deviation region clustering, honest `measuredBy: 'boolean' | 'not_measured'` volume delta reporting, CLI `compare-bodies`, and `'full'`-tier MCP `compare_bodies` (preserving the 10-tool core MCP budget).
- **Custom Sketch Cell-Grid Patterns (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-cli`, `#3861`, `#4082`, PRs #4063, #4087)**:
  - Extended `cell-grid` with custom analytic Line+Arc `cellSketch` loops, anisotropic `pitchX`/`pitchY`, row `stagger`, `cellAngle`, alternating mirror `flip`, `cellOrigin`, exact segment/arc minimum-web validation, and analytic boundary trimming across planar, cylindrical, and NURBS faces; added `renumber`/`kicadPcb` node-index remapping for `cellSketch`, `rail-revolve`, `surface-loft`, `surface-sweep`, and `sheet-perforate`.
- **First-Class Sheet-Metal Flat Pattern Drawing View & Live Bend Table Sync (`@barocss/cad-model`, `@barocss/cad-sheet`, `#3859`, `#4086`, PRs #4078, #4094)**:
  - Added `DrawingSettings.flatPatterns` (`flat_pattern:<id>` views) with exact `0°/90°/180°/270°` analytic projection, uniform-winding native DXF `CIRCLE` consolidation, outer/cutout bend-line clipping with exact arc-vertex ray parity, ISO 128 UP/DOWN bend lines & upright bend notes, and automatic Bend Table (`flat_bends_table`) synced across `fixedFace` overrides (preserving `bendTable` & DIN 6935 roll rules).
- **6-DoF 3D Mouse (WebHID Multi-Device + OpenAxis Bridge), Surface-Traced Pivot & `stopZoomAtModel` (`@barocss/viewer`, `@barocss/cad-react`, `#3876`, `#4042`, `#4043`, `#4079`, `#4092`, `#4093`, PRs #4045, #4076, #4081, #4096)**:
  - Added multi-device WebHID + loopback-guarded OpenAxis bridge 6-DoF controllers, Rodrigues surface-traced pivot orbit with turntable lock, unified perspective/orthographic `stopZoomAtModel`, headless `useSixDofNavigation` React hook, orthographic picking/projection/zoom `orthoHeight` scaling in `computeZoomCamera` & `Presenter`, and WebHID/React async open/dispose lifecycle hardening.
- **Additional Kernel, Plugin & CI Hardening (`#4033`, `#4034`, `#4036`, `#4037`, `#4038`, `#4054`, `#4077`, `#4083`, `#4090`, PRs #4039, #4044, #4058, #4084, #4085, #4087, #4088, #4091)**:
  - Hardened cosmetic thread rebinding for parameterized `rotate`/`scale`, arbitrary-plane Householder `mirror` + handedness flip, and post-scale diameter mismatch diagnostics (`#4077`).
  - Hardened PLM/3MF/TPMS (`±Infinity` `domainSdf` interpolation in `generateTpmsLatticeMesh`), mold side-core cavity consumption, sheet-recognize/jog/shaft/URDF validation, and rigid-offset `rail-revolve` verification.
  - Consolidated `cad-ci.yml` (2-shard projection, world-reader checks merged in, auto-running changed package tests via `scripts/run-changed-tests.mjs`), enforced test-file hygiene in `AGENTS.md`, and removed the `572 KB` `scripts/api-surface-snapshot.json` in favor of fast `exports` ↔ `publishConfig.exports` parity & `.d.ts` syntax integrity checks (`pnpm check:api`).

## [0.5.23] - 2026-12-15

### Highlights — 6 Major Core CAD/Assembly/Sheet/Config/COTS Features + Full QA/Security Hardening (14 PRs, Zero Open Bug Issues)
- **Inline Parameter Definitions (`name = expr`) & Declarative JSON Design Forms (`@barocss/cad-model`, `@barocss/cad-cli`, `#3889`, `#4009`, `#4010`, `#4013`, PRs #4000, #4021)**:
  - Added inline `name = expr` parameter creation/binding across sketch & 3D feature editors with full usage-ownership guards (preventing unintended global renames on shared params while preserving exclusive auto-dim renames), slot `length` and outline numeric updates, and `PARAMETER_UNBINDABLE` refusal.
  - Added declarative JSON Design Forms (`designForms`) with static Layer-0 ReDoS regex validation, `MAX_DESIGN_FORM_TEXT_LENGTH = 4096` guard, `visibleWhen` tight-subtraction parsing (`width-wall > 10`), strict empty-doc & vertex TopoKey selection checks, and plugin argument guards.
- **Cosmetic Threads, Standard Thread/Hole Preset Catalog, ISO 6410 Drawing & AP242 PMI (`@barocss/cad`, `@barocss/cad-model`, `#3858`, `#4008`, PRs #4002, #4017)**:
  - Added zero-triangle-overhead cosmetic threads (`mode: 'cosmetic'`), ISO Metric / UNC / UNF / BSP / NPT thread & hole preset catalog, ISO 6410 drawing projection marks/callouts, and STEP AP242 semantic thread PMI.
  - Hardened downstream transform re-derivation (translate/rotate/mirror/scale), non-cylindrical & sub-pitch pruning, symmetric `#` split-face STEP PMI matching, negative-axis 2D drawing & 3D viewport ring `end` alignment, and upfront `length < pitch` refusal (`FACE_THREAD_SIZE`).
- **Sheet Metal Auto-Recognize, Interior Sketch-Line Jog, Press-Brake BD/BA Unfold & Segmented Edge Flanges (`@barocss/cad-sheet`, `#3868`, `#4015`, `#4022`, PRs #4012, #4019, #4026)**:
  - Added `sheet-recognize` / `measureSheetBody` with DIN 6935 Bend/Roll classification (`R/T >= 5 -> K=0.5`), single-feature interior sketch-line `sheet-jog`, press-brake chart `deduction`/`allowance`/`k_factor` conversion with exact 90° `bendDeduction90`/`bendAllowance90`, and multi-segment `sheet-flange` with flush-segment merging and boundary-clamped interior reliefs.
  - Hardened `sheetBendTable` explicit `din6935RollThreshold` recomputation and per-bend domain guards, plus `sheet-recognize` top-level rule vs `newRule` conflict refusal and `referenceAngle`/`referenceAngleDeg` parity.
- **Immutable Configuration `rowId`s, Drawing Family/CSV Tables & CLI/MCP Batch Variant Export (`@barocss/cad-model`, `@barocss/cad-cli`, `#3872`, `#4018`, `#4024`, PRs #4014, #4023, #4027)**:
  - Added monotonic never-reused `rowId`s (`cfg_<k>` + `retiredRowIds`), lossless CSV/JSON round-trip preserving formula cells (`=expr`) and feature suppression states, child numeric-override precedence over inherited formulas, and safe `deleteConfigurationRow` child materialization & re-parenting.
  - Added Drawing Family Tables (`from: 'family'`, evaluating `doc.parameterExpressions` per row within `<= 1e-6 mm` across SVG/PDF/DXF) and RFC-4180 CSV-linked General Tables (`from: 'csv'`).
  - Added `barocss-cad export-variants` CLI subcommand and `'full'`-tier `export_variants` MCP tool (`step`, `stl`, `3mf`, `dxf`, `pdf`, `glb`, `svg` + `manifest.json` + `variants.csv`) with cross-platform Windows/POSIX path guards, strict `verifyMode`/`rowIds`/`quality` validation, collision-free dedup, and exact per-body multi-material `massG` & volume-weighted `densityGPerCm3`.
- **Local-Only Coordinate Frame Isolation (`PART_ISOLATED_EXTERNAL_REF`) & Minimal Rebuild Radius (`@barocss/cad-model`, `#3903`, `#4020`, PRs #4016, #4026)**:
  - Added `frameIsolation: 'local-only'`, `createLocalDatumFrame` (`local:origin`, `local:x/y/z`, `local:xy/yz/zx`), `publishedElements` boundary checks, active-ancestor shared-doc validation, revision/edit isolation precedence (`offerRevision`/`acceptRevision`/`editDefinition`), and `computeAssemblyInvalidationRadius` (stopping mate BFS at `'base'` and unedited `grounded` parts while preserving 100% sibling B-Rep cache hits).
- **COTS Mass/CoM/Inertia Overrides & Visual-Separated Collision Proxies (`@barocss/cad-model`, `@barocss/cad-cae`, `@barocss/physics`, `@barocss/cad-cli`, `#3877`, `#4028`, PRs #4025, #4030)**:
  - Added `PhysicalOverride` (SPD + triangle-inequality validated inertia tensor, provenance tracking, Safe Save symmetry) and visual-separated `CollisionOverride` (`exact_mesh`, `convex_hull`, `box`, `cylinder` with right-handed X/Y/Z outward winding, `sphere`, `custom_body`, `enabled: false`) across Steiner parallel-axis assembly roll-ups (including nested sub-assembly mass-only overrides), BOM, stability, drop-settle, motion clearance, URDF/MJCF/USD/SDF exporters, CAE robotics, and `'full'`-tier MCP tools (`get_physical_overrides`, `set_physical_override`).
- **Cross-Package Kernel, Viewer & Parts Hardening (`@barocss/cad`, `@barocss/viewer`, `@barocss/cad-parts`, `#4004`–`#4007`, PR #4011)**:
  - Hardened `edgeRadii` fallback handling, non-finite diff summary checks, and spline/shaft parameter guards.

## [0.5.22] - 2026-12-15

### Highlights — All 6/6 Tier-A Core Kernel Features, Tier-B Kernel Trust Proofs (#3730/#3731), Sweeps #5–#7, QA Hardening & Plugin READMEs (18 PRs, Zero Open Bug Issues)
- **Combine Cut Clearance Offset (`@barocss/cad`, `@barocss/cad-model`, `#3867`, `#3960`, `#3961`, PRs #3959, #3964)**:
  - Added exact clearance offset (`offset`, `offsetFaces`, `offsetEdges`) to Combine Cut booleans with hardened multi-hole and cone twin-edge handling, plus CLI CAE validation guards.
- **G2 Curvature-Continuous Fillet, Per-Edge `edgeRadii` & G2 Smooth Corner Patch (`@barocss/cad`, `#3865`, PR #3965)**:
  - Added G2 curvature-continuous rolling-ball fillets, per-edge variable `edgeRadii`, and smooth G2 corner patches.
- **3D Sketch Geometric Constraint/Dimension Solver & 3D Planar Loop Extraction (`@barocss/cad`, `@barocss/cad-model`, `#3895`, `#3971`, `#3979`, `#3980`, PRs #3967, #3982)**:
  - Added 3D GCS constraint/dimension solver and 3D planar loop extraction, plus drag/±90° plane angle fixes, antiparallel/5+pt planar loop handling, and `difference` command-script export.
- **Extrude To Next, Construction Plane/Point Termination & Through-Hole Far-Side Seat (`@barocss/cad`, `@barocss/cad-model`, `#3866`, `#3983`, `#3984`, `#3987`, PRs #3966, #3989, #3991)**:
  - Added `to: 'next'`, `fromObject`/construction plane & point termination boundaries, and through-hole far-side counterbore/countersink seats with full command-script serialization/replay and `docs/commands-reference.md` parity.
- **Rail Revolve — Axis + Side Profile + Elliptical/Polygon/Freeform Rail (`@barocss/cad`, `@barocss/cad-model`, `#3946`, `#3990`, `#3995`, PRs #3985, #3993, #4001)**:
  - Added exact `railRevolve` (`radial-proportional` and `rigid-offset` modes) with upfront `minOffsetR <= axisTol` pinch refusal (`RAIL_REVOLVE_SELF_INTERSECTION`), expanded axial inner bore wall construction, accurate `RAIL_REVOLVE_OPEN_SOLID` classification, strict finite/non-zero `axis` command validation, and unmapped profile/rail script skip guards.
- **Tangent Face-Chain & Partial Cylinder/Cone Equidistant Emboss Wrap (`@barocss/cad`, `@barocss/cad-model`, `#3909`, `#3992`, PRs #3981, #3998)**:
  - Added tangent face-chain traversal and partial cylinder/cone equidistant emboss wrap, removed reversed-sense planar double-inversion, fixed wide-angle (`halfAngle > 30°`) cone `|dPsi| >= π/2` wrapping, and added multi-sheet `±k·2π·sin(α)` opposite-seam boundary/hole collision checks.
- **Tier-B Kernel Trust Proofs — Validator Meta-Verification Corpus CI Gate & `export_step` Self Cross-Validation (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-cli`, `#3730`, `#3731`, `#3996`, PRs #3994, #4001)**:
  - Added 18 known-bad validator meta-verification recipes across all 8 validator families (`check:validator-meta` + 6-probe neutralized-validator self-test + `docs/validator-meta.md`).
  - Added default-ON `exportStepVerified` / `verifyStepRoundTrip` / `compareExportGeometryMetrics` re-import cross-validation across `@barocss/cad`, `exportStudioStep`, `cad-cli`, and MCP `export_step` with 8 registered `EXPORT_CROSS_VALIDATION_*` refusal codes and explicit `NaN`/non-finite failure guards.
- **Package-Wide Sweeps #5–#7, PLM Frustum Hardening & External Plugin READMEs (`#3962`, `#3963`, `#3968`–`#3970`, `#3972`–`#3975`, `#3977`, `#3978`, `#3997`, PRs #3962, #3976, #3986, #3988, #4001)**:
  - Hardened `@barocss/viewer` (finite/zero-canvas/clipping guards + `lookAtMatrix` `±X` rank-3 basis), `@barocss/cad-sheet`, `@barocss/cad-frames`, `@barocss/physics`, `@barocss/plugin-convergent-mesh` (PLY/E57 parser/encoder hardening), `@barocss/plugin-plm-streaming` (`buildCameraFrustum` `±Y` non-collinear basis), `@barocss/cad-react` (multi-body STL merge, slider normalization, history parity), and `@barocss/cad-cli` (`comparePicture` bounds).
  - Authored comprehensive API/DFM READMEs for all 6 `@barocss/plugin-*` packages.

## [0.5.21] - 2026-12-15

### Highlights — All 4 Package-Wide Sweeps + 7 Automated Boundary Fuzz Suites (8 Issues Closed Across 6 PRs, incl. 5 P1s)
- **`@barocss/gpu` Package-Wide Sweep & Fuzz Suite (P1 `#3947`, P1 `#3948`, PR #3954)**:
  - Hardened `class-a-surface.ts` (finite 16-CV checks, bounded `sampleCount ∈ [3, 4096]`, domain guards, WGSL `smoothstep` divisor guard), `digital-twin.ts` (NaN-free thermal RGB/uniforms, monotonic ring `ingest()`, capped `anomalyLog <= 4096`, bounded `benchmarkDigitalTwinThroughput`), `webxr-spatial.ts` (monotonic WGSL `smoothstep`), `compute/dispatch.ts` (rejected-pipeline eviction + fault-isolated `unmap()`/`destroy()`), and compute/engine grid & counter bounds + `gpu-boundary-fuzz-sweep.test.mjs`.
- **`@barocss/cad-cae` Package-Wide Sweep across 83 Files & Fuzz Suite (`#3950`, PR #3956)**:
  - Hardened `harmonic-strain-wave-gear`, `hydrostatic-bearing`, `magnetic-coupling`, and `mechanical-face-seal`, introduced shared internal `src/internal/validation.ts`, added `O(1)` modulo C-axis unwrapping and OOM/step/grid caps across Tier A analysis/CAM/SDF/FEA solvers, enforced prototype-safe `assertOwnKey` across all lookup tables, and added `cae-boundary-fuzz-sweep.test.mjs` (`800+` fuzz mutations).
- **`@barocss/cad-parts` + `@barocss/cad-projection` Package-Wide Sweeps & Fuzz Suites (P1 `#3945`, `#3951`, PRs #3949, #3955)**:
  - Hardened `buildTSlotNut` and all 14 sibling `build*` part builders via internal `part-validation.ts` + prototype-safe table lookups + `parts-boundary-fuzz-sweep.test.mjs`.
  - Hardened `shop-annotations.ts` (`boltCircles`, `revisionClouds` scallop caps, hole/bend/centermark/ordinate/table guards), `detail.ts`, `break-view.ts`, `sheet-layout.ts` (`O(1)` silhouette extrema & prototype-safe presets), `dxf.ts`, `section-views.ts`, `diff.ts`, and `inspect.ts` + `projection-boundary-fuzz-sweep.test.ts`.
- **External `@barocss/plugin-*` Package-Wide Sweep & Mold-Plastics B-Rep Hardening (P1 `#3943`, `#3952`, P1 `#3953`, PRs #3944, #3957)**:
  - `@barocss/plugin-mold-plastics`: Distinguished subsumed sliders from disjoint booleans, preserved curved NURBS inner-loop shut-offs, and hardened concave `'ruled'` parting skirts and slider bounds (`#3943`).
  - `@barocss/plugin-lattice-3mf`, `@barocss/plugin-vcarve-text`, `@barocss/plugin-convergent-mesh`, `@barocss/plugin-ai-diff`: Added TPMS node (`<= 2_000_000`) & SIMP element (`<= 20_000`) OOM caps (`#3953`), `extrudeExplodedText` `from` & `ringToPrimitives` guards (`#3952`), convergent-mesh & AI-diff domain bounds, and 4 automated boundary fuzz suites.

## [0.5.20] - 2026-12-15

### Highlights — PLM ECO Gate & HLOD/OPFS Recovery, BIM/IFC/BCF Hardening & WebXR Spatial Guards (4 Issues Closed Across 3 PRs, incl. 2 P1s)
- **PLM ECO Release Gate, Revision Immutability & HLOD/OPFS Streaming Recovery (`@barocss/plugin-plm-streaming`, P1 `#3935`, `#3936`, PR #3937)**:
  - Hardened ECO release-gate quorum, revision immutability, atomic BOM updates, HLOD bounds validation, and OPFS retry/recovery paths.
- **BIM Clash Grid OOM Cap, IFC 4.3 SPF String Masking, BCF XML Escaping & RTE Finite Guards (`@barocss/gpu`, P1 `#3939`, PR #3940)**:
  - Bounded `detectBimDisciplineClashes` with finite `cellSizeM`/`softClearanceM`/`maxReportedClashes`/`boundsM` checks and per-element (`512`) / total (`2M`) spatial-hash cell caps with oversized fallback routing.
  - Masked quoted STEP strings and `#id` entity refs in `parseIfc43Spf` while preserving ISO 10303-21 trailing-decimal and `+`-signed reals, escaped all 5 XML special characters in `exportClashesToBcf`, and guarded Float32-representable finite 3D coordinates across RTE helpers.
- **WebXR Two-Hand Section Plane, `±π` Yaw Wrap & Stereo/Snap/CRDT Guards (`@barocss/gpu`, `#3938`, PR #3941)**:
  - Hardened `evaluateTwoHandSectionPlane` with non-parallel auxiliary axis selection for strictly orthonormal bases, wrapped `evaluatePinchManipulation` yaw deltas into `(-π, π]`, normalized stereo quaternions, enforced finite snap probes, and validated `WebXrCollabSession.mergeRemoteState` Lamport clocks and coordinates.

## [0.5.19] - 2026-12-15

### Highlights — Multiphysics OOM Hardening, GPU Teardown Isolation, Sketch Expression Parity & 3MF Validation (4 Issues Closed Across 4 PRs)
- **Multiphysics OOM Loop-Count, Prandtl-Meyer Cap & Finite Domain Hardening (`@barocss/cad-cae/multiphysics`, P1 `#3932`, PR #3933)**:
  - Bounded `harmonicCount` (`[1, 1000]`), `panelCountPerSide` (`[10, 2000]`), `integrationSteps` (`[40, 10000]`), and `sampleIntervals` (`[2, 5000]`) across `acoustic-muffler.ts`, `aero-airfoil-drag.ts`, and `pneumatic-gas-spring.ts` — eliminating `Infinity` V8 heap OOM and `NaN` silent empty returns.
  - Capped `solvePrandtlMeyerExpansion` at `M <= 1e6` (`bracketSteps <= 40`), hardened `evaluateThetaBetaM` against hypersonic overflow and near-sonic bracket inversions in `aerospace-supersonic-oblique-shock.ts`, and enforced finite/domain `RangeError` guards on all scalars, enums, NACA 4-digit profiles, and `evalFrequenciesHz`.
- **WebGPU `ViewerRenderTarget` / `PathTraceSession` Teardown Isolation (`@barocss/gpu`, `#3928`, PR #3931)**:
  - Isolated `RenderTarget` and `PathTraceSession` teardown and readback `unmap()`/`destroy()` across `Viewer.dispose()` and GPU device loss so partial disposal failures never leak sibling GPU buffers or textures.
- **Sketch Graph Expression & Domain Validation Parity (`@barocss/cad-model`, `#3927`, PR #3930)**:
  - Enforced expression and domain validation parity in `sketchGraphOps` (`add_constraint` / `set_dimension`) with prototype-safe `BUILTIN_FUNCTIONS` lookups.
- **3MF Resource & Additive Printability Option Validation (`@barocss/plugin-lattice-3mf`, `#3926`, PR #3929)**:
  - Guarded 3MF resource IDs, `decimals`, `materialIndex`, and AM printability/support options upfront against invalid and non-finite inputs.

## [0.5.18] - 2026-12-15

### Highlights — WebGPU Compute Accel, Three.js Bridge, V-Carve & Structural Frame Hardware Hardening (5 Issues Closed Across 5 PRs)
- **WebGPU Compute Accel & Multiphysics Buffer/CSR Hardening (`@barocss/gpu`, `#3913`, `#3920`, PRs #3916, #3923)**:
  - Hardened `cad-compute-accel.ts` (`extractFrustumPlanesFromViewProj`, `packInstanceAabbs`, `cullInstanceAabbsCpu`, `FRUSTUM_CULL_AABB_WGSL`, `tessellateBicubicPatchCpu/WebGpu`, `PARAMETRIC_PATCH_TESSELLATE_WGSL`, `validateComputeWgslSource`, `benchmarkFrustumCulling10k`) against non-finite/infinite projection matrices, inverted/non-finite AABBs, large-coordinate normal overflow, nested/unclosed WGSL comments, and invalid benchmark bounds (`#3920`).
  - Isolated GPU buffer `destroy()`/`unmap()` teardown across all 4 WebGPU multiphysics executors (`executeStructuralFeaGpu`, FDTD, LBM, Rayleigh) and validated FEA CSR node indices, mesh bounds, `tolerance`, and `maxIterations` (`#3913`).
- **Three.js Bridge Normal, Style-Sync & Disposal Hardening (`@barocss/cad-interop`, `#3919`, PR #3921)**:
  - Guarded non-finite normals, synchronized `updateThreeCadGroup` style options cleanly, and isolated `dispose()` teardown so a throwing geometry/material disposal never leaks sibling resources.
- **V-Carve & Equation-Surface Parameter/UV Validation (`@barocss/plugin-vcarve-text`, `#3917`, PR #3918)**:
  - Validated optional V-carve and parametric equation-surface parameters and UV bounds upfront with clear structured errors.
- **Structural Frame Corner Bracket & Sibling Hardware Builders (`@barocss/cad-frames`, `#3922`, PR #3924)**:
  - Enforced upfront `Number.isFinite` & physical domain `fail('PARAMETER', ...)` guards across all 7 numeric inputs and enums in `buildFrameCornerBracket` plus `legHolePositions` overflow checks, and audited/hardened `frame-base-plate`, `frame-clamp`, `frame-lug`, and `frame-splice`.

## [0.5.17] - 2026-12-15

### Highlights — GPU Rollback Safety, MBD Infinite-Loop & Codec Hardening Across 6 Core SDKs (7 Issues Closed Across 5 PRs)
- **WebGPU Viewer Rollback-Safe Resource Allocation & Isolated Teardown (`@barocss/gpu`, P1 `#3908`, PR #3911)**:
  - Made `Viewer.ensureTargets()`, `ensureOit()`, and post-processing render-target allocators strictly rollback-safe on partial WebGPU allocation failures and isolated `dispose()` teardown so failed allocations never leak orphaned textures or leave half-initialized render targets.
- **Multibody Dynamics Solver Infinite-Loop, Crash & Domain Hardening (`@barocss/physics`, P1 `#3912`, PR #3914)**:
  - Enforced `Number.isFinite`, positive/non-negative physical domain, integer sampling, and `10_000_000`-step cap `RangeError` guards across `simulateHarmonicOscillatorRk4`, `simulateCamFollowerMbd`, `evaluateCamMotionLaw`, `compileCamSegments`, and `sampleCamProfileMeters` — eliminating `dtS=0`/`Infinity` hangs, empty-`samples` crashes, and negative `hertzStiffnessNPerM15` `NaN` propagation.
- **Plane-Clipping Math, `<CadViewport />` Fallback Demotion, CAE Manufacturing Solvers & Image Codec Security (`#3897`, `#3899`, `#3904`–`#3906`, PRs #3902, #3907, #3910)**:
  - `@barocss/cad-projection`: Added `[0, 1]`-clamped `clipPlaneParam` and consistent boundary classification across `clipTriangleByPlane`, `clipTriangleCutSegment`, and `clipSegmentByPlane` (`#3897`).
  - `@barocss/cad-react`: Reordered 2D SVG & HLR fallback evaluation strictly before `status`/`activeBackend`/`onBackendChange` so failed fallbacks demote cleanly to `status="error"`, `activeBackend="none"`, and error UI + `Retry 3D` (`#3899`).
  - `@barocss/cad-cae`: Hardened manufacturing solvers against WLF viscosity overflow, invalid presets, non-finite inputs, and shallow-cup empty stages (`#3904`, `#3905`).
  - `@barocss/cad-cli`: Hardened JPEG marker/bit-reader bounds, PNG `inflateSync` bounded output (`maxOutputLength` zlib-bomb OOM guard across standard & Adam7 interlaced PNGs), and strict ISO/IEC 15948 `(colorType, bitDepth)` validation (`#3906`).

## [0.5.16] - 2026-12-15

### Highlights — Exact Degree-3 Sweep Unions, Real B-Rep Mold Tooling Split & Full 19-Package Hardening (11 Issues Closed Across 7 PRs)
- **Exact Degree-3 Rational Circular/Slot Sweeps & Boolean `selfTouch` Surviving-Boundary Guard (`@barocss/cad`, `#3878`, PR #3893)**:
  - Extended `parseClosedPlanarLineArcPath` via `extractPlanarQuadraticSpan()` to certify degree-3 clamped rational circular arcs and collinear straight spans (matching 3D skeleton exports), emitting exact analytic planes/cylinders/cones/tori for closed circular/slot sweeps with exact Pappus volumes and eliminating mixed deg-2/deg-3 non-manifold and seam phase-offset failures.
  - Guarded `selfTouch()` in `analytic-boolean.ts` to verify the candidate point lies on a surviving face of the boolean result before probing (eliminating false-positive refusals on engulfed interior/removed exterior touches while preserving genuine boundary-pinch refusals) and wired `tryTightenedMicroGapRetry()` on the post-`selfTouch` fallback path.
- **Real Analytic B-Rep Mold Tooling Split & Plastic Enclosure Hardening (`@barocss/plugin-mold-plastics`, `#3715`, `#3721`, `#3891`, PRs #3882, #3888, #3898)**:
  - Replaced AABB mold cavity/core/side-core pocket proxies with exact `booleanAnalytic` subtraction & mold-block clipping, exact `brepMassProperties` volumes, conservative curved NURBS broad-phase AABB overlap (`conservativeWorldBounds`), Möller–Trumbore ray-visibility undercut classification, curved parting-line silhouette chaining (`'radiated'` vs `'ruled'`), and exact inner-loop NURBS shut-off patches (`#3715`).
  - Added analytic curved-shell `upToNext` rib trimming (cylindrical & spherical shells), heat-set boss insert depth enforcement, cantilever catch clearance/style wiring, and unified upfront integer/range validation on annular snap-fit `reliefSlotCount` (`#3721`, `#3891`).
- **Mesh Clearance, AI Copilot B-Rep & Tier-1 Core SDK Hardening (`#3874`, `#3875`, `#3883`–`#3887`, PRs #3881, #3892, #3896)**:
  - Hardened `meshClearance` / `voxelInsideFlags` against degenerate/non-finite meshes and fixed `@barocss/plugin-ai-diff` copilot B-Rep bore/cavity/hole generation (`#3874`, `#3875`).
  - `@barocss/cad-interop` & `@barocss/cad-cli`: Exact `Float32Array` GLB accessor `min`/`max`, valid glTF 2.0 empty point-cloud GLB (`displayedCount === 0`), non-finite/overflow position refusals, glTF 2.0 §3.7.2.1 unit normal fallback, and 40-write same-ms atomic write stress coverage (`#3885`, `#3886`).
  - `@barocss/cad-parts`, `@barocss/cad-cae` & `@barocss/cad-projection`: Fixed `male-female` hex-standoff default `boreDepth` for `bodyHeight ∈ [2.0, 2.5)` + finite `center`/`from` guards (`#3883`); added `Number.isFinite` & non-negative coefficient guards across all 4 structural CAE solvers (`#3884`); enforced upfront `validateExplodeOptions` for `explodeFactor`/`coincidentStep`/`center`/`offsets` across `explodeBreps` & `explodeProjectionItems` (`#3887`).

## [0.5.15] - 2026-12-15

### Highlights — Stage 2B Microkernel Extraction (19/19 MIT Tarballs, Zero Duplication) + Full Plugin & Core Hardening (22 Issues Closed Across 14 PRs)
- **Stage 2B Microkernel Removal & 19/19 Publishable MIT Packages (`@barocss/cad`, `@barocss/plugin-*`, PR #3871)**:
  - Removed all 12 external plugin domain source modules (`-18,448` net lines, 216 re-exported symbols) from `packages/barocss-cad/src/`, migrating internal higher-layer consumers (`@barocss/cad-interop`, `@barocss/cad-projection`, `@barocss/cad-model`) and 12+ dedicated plugin test suites into their owning `@barocss/plugin-*` packages.
  - Kept shared Layer 0 / core draft primitives solely in `@barocss/cad` (`general-draft-engine`, `mesh-clearance`, `voxel-field`, `point-cloud-spatial`, `sketch/explode-text`) and deduplicated plugin copies via thin re-exports (zero duplicated code across the workspace; strict one-way `plugin -> core` boundary).
  - Hardened `scripts/check-microkernel-boundary.mjs` (`FORBIDDEN_EXTRACTED_PLUGIN_FILES`) and upgraded `PUBLIC_SDKS`, `PUBLISHABLE_PACKAGES`, `api-surface-snapshot.json`, and `.github/workflows/release.yml` to verify and release all **19/19** MIT SDK & plugin tarballs (`13` core SDKs + `6` `@barocss/plugin-*`).
- **All 6 `@barocss/plugin-*` Domains Hardened (`#3700`, `#3805`–`#3814`, `#3840`, `#3841`, PRs #3843, #3844, #3845, #3849, #3853)**:
  - `@barocss/plugin-plm-streaming`: Unbounded ERP JSON export (`maxItems` + truncation metadata), exact unused-part ECO delta / `fromRevision` filtering / WIP reverse-index pruning / RFC 4180 CSV escaping, cache-admitted `LazyExactBrepLoader`, and collision-free reversible OPFS key encoding (`#3805`–`#3807`).
  - `@barocss/plugin-convergent-mesh`: XYZ column reordering, PLY/E57 binary bounds, and watertight/residual mesh handling (`#3808`, `#3809`, `#3814`).
  - `@barocss/plugin-lattice-3mf` & `@barocss/plugin-ai-diff`: Build-direction/watertight/3MF XML fixes (`#3810`), SO(2) rotation invariance & nested-hole rejection (`#3811`), and frustum revolve / drafted polygon extrude / `0^0` differentiable B-Rep Jacobians (`#3812`).
  - `@barocss/plugin-mold-plastics`: Custom `minDraftAngleDeg`, NaN/Infinity guards, per-slider undercut assignment (`#3840`), and plastic enclosure plane/rib/boss/annular-snap validation (`#3841`).
  - `@barocss/plugin-vcarve-text`: Full-circle `2π±ε` arc/bulge preservation (`#3813`), hole-aware medial-axis V-carve triangulation, coherent 3D NURBS surface normals across `nz = 0`, and strict-valid periodic cylinder/sphere/torus equation B-Reps (`#3700`).
- **Core Kernel, Draft, Parts, Sheet Metal, Projection, Model, CAE, React & CLI Fixes (`#3723`, `#3775`, `#3831`–`#3833`, `#3837`, `#3838`, `#3846`, `#3847`, `#3851`, `#3852`, PRs #3835, #3836, #3839, #3848, #3850, #3856, #3857)**:
  - Monotonic miter-corner reparameterization, partial `mode: 'step'` topology, and through-hole inner-loop preservation in `draftFromPartingLine` (`#3723`).
  - Extracted 7 shared Layer 0/2 geometry & topology SSOT utilities (`#3775`); periodic UV torus seam chaining in `projectedCurveFromViews` (`#3837`); cleared stale expressions on `set_dimension` numeric override (`#3838`).
  - Finite fastener dimension guards (`#3851`), sheet-convert stale table cleanup / `kFactor` validation / tangent bend-angle filtering (`#3852`), break-view edge metadata translation (`#3846`), warm MCP HTTP session hardening (`#3847`), ball-screw & interference shrink-fit CAE guards (`#3831`, `#3832`), and React measure/parameter sync fixes (`#3833`).

## [0.5.14] - 2026-12-14

### Highlights — Full Workspace QA Sweep (29 Core Issues Closed Across 9 PRs; 0 Open Core Kernel / Model / CLI / CAE QA Issues)
- **Core Kernel Surfacing, Blend/Offset, Direct Heal & O(N) Radial-Edge Cellular Complex (`@barocss/cad`, `@barocss/cad-parts`, #3660, #3697, #3768, #3770, #3774, #3802, PR #3825, PR #3826, PR #3827)**:
  - Exact rational NURBS 1st derivatives + multi-seed damped 2×2 Gauss-Newton + station-first grid locking in `network-surface` (`#3697`).
  - True analytic/curvature classification on zero-offset `offsetSurface` (`#3770`) and circular gap-complement arc-span unwrapping across `±π` in `rollover-fillet` (`#3768`).
  - Exact analytic cone carrier verification and inner void-shell removal (`Strategy 3v`) in `direct-heal-analytic` (`#3774`).
  - Eliminated $O(N^2)$ hotspots in `buildRadialEdgeComplex` via 27-neighbor vertex, edge-midpoint (`4*tol` seam-safe), and face-centroid spatial grids + $O(1)$ head-index BFS + `WeakMap` lookup cache (`#3660`).
  - Multi-step shaft `axialEndBore` wall-thickness & blind-depth validation across all overlapped/shoulder steps in `createAnchoredShaft` (`#3802`).
- **2D Sketch Solver, Model Validation, View Picking, Interop & CLI Lifecycle (`@barocss/cad-model`, `@barocss/cad-interop`, `@barocss/cad-cli`, #3788, #3789, #3791, #3819, #3823, #3824, PR #3818, PR #3829)**:
  - Shared-vertex `collinear` zero-row Jacobian elimination and on-line `point_line_distance` normal initialization (`#3819`).
  - Strict `cam.up`, non-collinear `±Y` camera fallback, and `ALLOWED_VIEW_PRESETS` validation in `viewPick` (`#3823`).
  - Strict plane/array validation, script `featureId` remapping, and `edgeMaterial` disposal lifecycle (`#3788`, `#3789`, `#3791`).
  - Unref'd/finally-cleared `waitMs` timeout in `getRenderJobStatus` and active-only `cancelledIds` guard in `cancelRenderJob` (`#3824`).
- **Engineering Drawing Projection, 3D Viewer & React Viewport (`@barocss/cad-projection`, `@barocss/viewer`, `@barocss/cad-react`, #3787, #3790, #3792–#3797, PR #3816, PR #3817, PR #3826)**:
  - Right-handed stepped section slabs, segment-based cut axis, and pre-margin broken-out depth guard (`#3787`, `#3790`).
  - Fallback clip sign, offscreen shader probe, orthographic projection, pure selection effect, deferred object-URL revoke, and deduplicated `onBackendChange` across 3D & 2D fallback backends (`#3792`–`#3797`).
- **Engineering CAE Structural, Fatigue, Buckling, Aerodynamics & Bonded-Joint Solvers (`@barocss/cad-cae`, #3798–#3801, #3803, #3804, #3820–#3822, PR #3828, PR #3830)**:
  - Directional plate buckling (`#3798`), cancellation-free curved beam Winkler-Bach (`#3799`), fatigue static-overload & finite guards (`#3800`), `kgScale`-normalized FEA linear buckling (`#3801`), unit-torque Bredt torsion `J_eff` (`#3803`), and exact 2/4-wheel crane runway girder envelopes (`#3804`).
  - Unified NACA 4-digit domain validation (`#3820`), overflow-free/bounded Prandtl-Meyer expansion (`#3821`), and adhesive lap-joint isotropic Poisson/yield/peel guards (`#3822`).

## [0.5.13] - 2026-12-14

### Highlights — Complete Tier-0 Core Kernel Sweep (0 Open Core P0/P1 Issues): Blend/Fillet/Shell, Periodic Seams, Tolerant SSI & Analytic Booleans, Surfacing, 2D GCS Barrier, Sketch Model & Kernel Rigor Guardrails
- **Periodic Seam Normalization — Exact Rational Boehm Splitting & Full Branch Preservation (`@barocss/cad`, #3780, PR #3783)**:
  - Preserves ALL seam-crossing pcurve branches via 2-pass synchronized 3D edge, twin coedge, and loop splitting (both `forward` & `reversed` senses) using exact 4D homogeneous Boehm knot insertion so NURBS `degree >= 2` and rational `weights` are preserved identically with `strictCheck: true` and strict idempotency.
- **Tolerant SSI & Sketch Edge Extraction (`@barocss/cad` & `@barocss/cad-model`, #3764, #3778, PR #3786)**:
  - Requires symmetric `2×2` grid quad + midpoint support for 2D `'coincident-overlap'` (fixing diagonal/circular 1D tangent classification), adds coupled 4-variable damped Newton refinement + `SpatialVertexIndex27` welding + BFS multi-branch splitting + flush-preserving/volume-bounded boolean fallbacks.
  - Enforces `CHAIN_TOL` connectivity, mirrored-knot rational NURBS reversal, and geometric closed-loop detection for `profile: 'curve'` selections; resolves `driven-sketch` constraints via layer-1 IoC `drivenSketchResolver` with `full-sketch` parity.
- **Rollover Fillet Multi-Shell Order Independence & Resilient Shell Loop Inversion Pruning (`@barocss/cad`, #3767, #3769, PR #3784)**:
  - Validates closed solid shells independent of `body.shells` array order (`isClosedShell`, `computeShellSignedVolume`, `hasValidClosedSolidShells`).
  - Fixes `detectLoopInversion` for both zero-area degeneracy and wrong-winding inversions across `outer`/`inner` × `forward`/`reversed` (with coedge-to-coedge UV continuity gating on periodic seam-split loops) and genuinely prunes/heals offending faces via `deleteFacesAndHeal` or refuses explicitly with `[OFFSET_FOLDS]`.
- **Analytic Boolean Cylinder Tolerance, Symmetric Sew Non-Manifold Guard & Scale-Invariant UV Delaunay (`@barocss/cad`, #3773, #3772, #3771, PR #3781)**:
  - Scales `curve3Of` cylinder collapse by modeling tolerance `Math.max(tol, 1e-9 * s.r)` across all call sites; catches 3+ surfaces sharing one edge symmetrically in `sewSolid`; center-shifts & `1 / quadScale`-normalizes Lawson UV Delaunay predicates and area-scales `cotessPointInTriangle2D`.
- **Blend Surface Corner-Based Splitting, Periodic C2 Seams, Shared-Face/Viterbi DP & Signed Side A+B G1 (`@barocss/cad`, #3756, PR #3779)**:
  - Eliminates Gibbs corner overshoot and mid-edge seams via G0 corner pairing, global periodic C2 cubic interpolation + Boehm extraction for smooth loops, simultaneous `(uA, uB)` monotonic Case 3 merging, shared-face/DP face selection, and signed multi-sample Side A+B G1 diagnostics.
- **Ruled Surface & Surface Extrude Single-Closed-Curve & Mitering Hardening (`@barocss/cad`, #3749, #3782, PR #3757, PR #3785)**:
  - Fixes single closed curve (`curves.length === 1`) duplicate/orphan seam emission, exact 3D drafted corner miter planes, and smooth-seam angular tolerance.
- **2D GCS Inversion Barrier, Surface Patch / Trim-Extend, Boundary Fill, Schema Migration, Live Rules & Crush Rib (`@barocss/cad`, `@barocss/cad-model`, #3740, #3745, #3758, #3759, #3760, #3761, #3762, PR #3747, PR #3748, PR #3763, PR #3765, PR #3777)**:
  - Hardens 2D GCS inversion barrier (`L¹`/`L²` dynamic margin, zero-barrier polish, canonical sorted `triKey`, homotopy initialization), Coons/Gordon `surface-patch` & `trim-extend-surface`, cavity-aware `boundary-fill` & `schemaMigration`, analytic/NURBS `live-rules` symmetry, and `crush-rib` draft/spacing.
- **Kernel Rigor CI Guardrail (`PR #3766`)**:
  - Adds `cad-kernel-rigor` skill, shared `adversarial-fixtures.mjs`, and `pnpm check:antipatterns` enforced in `cad-ci.yml`.

## [0.5.12] - 2026-12-14

### Highlights — Tier-0 Core Kernel Hardening (Full-Round Fillet, Untrim, Cap Surface, Dome, Convergent Scan-to-B-Rep, Surface Repair & Helix Sweep) + Stage 2A Microkernel SPI v3 Plugin Architecture (`6` Official `@barocss/plugin-*` Packages)
- **Tier-0 Core Cap Surface Annular Coplanar Grouping, BFS Multi-Shell Splitting, `analytic` Preservation & Figure-8 Branching (`@barocss/cad`, #3728, PR #3734)**:
  - Clusters coplanar naked loops by 2D nesting depth to emit single annular planar caps with inner holes (solidifying hollow tubes/pipes and through-hole casings cleanly), splits disconnected shells via edge-connected BFS, preserves `analytic` / `color` descriptors with `flipAnalyticDescriptor` and `analyticPlane`, and prefers shortest coplanar loops at shared figure-8 vertices.
- **Tier-0 Core Modify→Dome Star-Kernel Guard, Uniform Inward Edge-Offset, CW/Embed Validation & Hole Refusal (`@barocss/cad`, #3726, PR #3735)**:
  - Normalizes CW `boundary2D` to CCW and validates `embed > 0`, computes exact 2D Sutherland–Hodgman star-shaped kernels for concave faces (refusing non-star U-shapes with `GEOMETRY`), replaces radial shrink with exact uniform inward edge-normal miter offsets & edge-distance `rMin`, and explicitly refuses faces with inner hole loops (`CAPABILITY`).
- **Tier-0 Core Untrim Surface BFS Shell Splitting & Welded Edge Tolerance Sync (`@barocss/cad`, #3725, PR #3727)**:
  - Splits disconnected untrimmed faces into per-component open shells via edge-connected BFS and synchronizes `edge.tolerance = Math.max(tol, 2 * g0, 2 * g1)` against actual welded vertex gaps for small-tolerance / freeform NURBS models.
- **Tier-0 Core Full-Round Fillet Exact 3D Tangent Cone, Undercut-Free Cutter & Continuity Guard (`@barocss/cad`, #3714, PR #3722)**:
  - Solves the exact 3D 3-plane angle-bisector tangent cone (`dot(n_k, axis) = -sinAlpha`), replaces the rectangular `capBox` with an exact tangent-bounded angular wedge prism eliminating below-equator undercuts (`arc > 180°`) and narrow-end slivers, fixes `centerFaceConsumed` for unnamed faces, and enforces `continuityThresholdDeg` with `FULL_ROUND_CONTINUITY_EXCEEDED`.
- **Stage 2A Microkernel SPI v3 Plugin Extraction & Boundary Enforcement (`@barocss/plugin-{plm-streaming,ai-diff,mold-plastics,convergent-mesh,lattice-3mf,vcarve-text}`, PR #3709, PR #3716, PR #3724)**:
  - Extracts 6 official SPI v3 plugin packages importing strictly one-way from `@barocss/cad` / `@barocss/cad/plugin` with `check:microkernel` hard-zero boundary enforcement and zero breaking changes in `0.5.x` (`@deprecated` re-exports retained in `@barocss/cad` until `v0.6.0`).
- **Convergent Mesh-to-B-Rep Exact Rational NURBS, Hole-Aware Datum Cut & Real Facet Booleans (`@barocss/cad`, #3699, PR #3703)**:
  - Emits exact degree-2 rational cylinder/cone/sphere/torus NURBS with `convFitTorus` and periodic seam deduplication, hole-aware non-convex `datum-plane-cut`, real `facetBoolean` `mounting-boss`/`cylindrical-hole`, and generalized Jacobi + tangent-plane-apex `convFitCone`.
- **Surface Repair & Helix/Guide Sweep Fidelity (`@barocss/cad`, #3695, #3696, PR #3702)**:
  - Fixes control-row U-inverse interpolation, quartic `dKappaOut`, periodic seam dedup, `law-angle` 90°+ normal handling, CW polygon normalization, guide-surface GN+RMF, and closed spine seam handling.

## [0.5.11] - 2026-12-14

### Highlights — 3D Sketch & Surfacing Correctness, SubD ↔ NURBS Bridge, Shared 27-Neighbor Vertex Welder + Pillar 5 Invariants (`79/79`), TNP Lineage & Full CLI/Bridge Security Hardening
- **3D Sketch Solver Single-Tangent NURBS, Persistent G2 Continuity, 360° Arc Rebuild & Geodesic Clipping (`@barocss/cad`, #3693, PR #3698)**:
  - Fixes 2-point single-tangent spline degree/knot consistency via exact quadratic-to-cubic degree elevation, persists `equal-curvature` G2 targets with Boehm knot insertion and 3D curvature vector diagnostics, rebuilds 360° full-circle arcs without collinearity errors, and clips `traceGeodesicUv` cleanly at surface domain exits.
- **Transverse CLI/Bridge Security Boundary Sweep across all 11 Modules (`@barocss/cad-cli`, #3671, #3681, PR #3674, PR #3682, PR #3694)**:
  - Enforces `realpathSync` + `path.relative` containment across `plugin-cli.ts`, `mcp-plugins.ts`, `skills.ts`, `renderJobs.ts`, `studioBridge.ts`, and `workspace_list`; closes dangling-symlink escapes in `mcpHardening.ts` and `writeAtomicBytes`; blocks non-loopback `studio_selection` SSRF and non-loopback `studioBridge` binding; adds `Host`/`Origin` guards on `plugin dev` and `studioBridge` with `413`/`503` caps; escapes TOML control characters in `init.ts`/`skills.ts`.
- **Shared 27-Neighbor Spatial Vertex Welder & Pillar 5 Kernel Invariants (`@barocss/cad`, PR #3692)**:
  - Introduces shared `SpatialVertexIndex27` / `weldPositions27` (`spatial-vertex-welder.ts`), migrates all 6 remaining single-cell vertex-hash seam sites (`mesh-brep`, `thicken-solid`, `setback-corner`/`setback-strip`, `convergent-mesh-brep`, `subd-sculpting-completeness`, `surface-emboss`), and expands `check:kernel-invariants` to `79/79` checks.
- **Thicken Solid & Surface Revolve Hardening (`@barocss/cad`, #3685, #3686, PR #3691)**:
  - Adds exact crease/corner miter offsets and crease-aware `OFFSET_FOLDS` refusal in `thickenSheetBrep`, plus single closed C2 spline splitting and cyclic loop rotation for on-axis segments in `revolveSurfaceSheet`.
- **SubD ↔ NURBS Bridge Symmetry, Spatial Matching, Pole Welding & Semi-Sharp Creases (`@barocss/cad`, #3687, PR #3690)**:
  - Eliminates 2× symmetry sculpt double-accumulation in $O(V + E)$, upgrades `enforceSubdCageSymmetry` to $O(V)$ 1:1 27-neighbor spatial matching, welds spherical/conical poles into manifold triangle fans in `nurbsSurfaceToSubdCage`, and fixes DeRose–Kass–Truong `sAvg` weight and remaining crease promotion.
- **Surface Sweep, N-Sided Fill & Multi-Guide Loft Fidelity (`@barocss/cad`, #3675, #3684, PR #3679, PR #3680, PR #3688, PR #3689)**:
  - Preserves `-N` orientation parity, adds closed 3D RMF holonomy closure and analytic curve tangents in `surface-sweep.ts`; adds Tikhonov-damped quad target fitting and symmetric G1/G2 corner compatibility in `nsided-fill`; preserves rational NURBS guide weights, auto-flips reversed guides, and tracks per-section circular rail phase in `loft-multi-guides` / `surface-loft`.
- **TNP Lineage Rematching & Watertight CDT/Seam Normalization (`@barocss/cad`, `@barocss/cad-model`, #3670, PR #3672, PR #3674, PR #3676)**:
  - Blocks silent edge misbinding on `legacyEdgeFaceMismatch` with per-node TopoKey caching, traces merged→split/deleted lineage aliases with multi-body scoping, and hardens watertight CDT/T-junction scanning and periodic seam/pole normalization.
- **CI Coverage Expansion (`@barocss/viewer`, `@barocss/gpu`, PR #3669)**:
  - Adds `+678` headless viewer (`103`) and GPU contract (`575`) tests to `CAD CI`.

## [0.5.10] - 2026-12-14

### Highlights — Kernel Invariants CI Gate (`75/75`), B-Rep Healing & Cellular Stabilization, Mesh Void Preservation, Sketch Graph Solver & `RegionRef` Lineage, Warm MCP Session Security
- **B-Rep Healing 1-Edge Circular Loops, Transitive Corner Tolerances, Opposing-Face Orientation & $O(E)$ Spatial Bucketing (`@barocss/cad`, #3662, PR #3665)**:
  - Preserves 1-edge closed circular disk caps and inner-loop-first faces in `removeMicroSliverFacesPass` / `estimateFaceSliverMetrics`, aggregates transitive vertex gaps onto final union-find roots, links stitched coedge twins, coherently flips opposing-orientation independent face components, buckets open edges in $O(E_{\text{open}})$, and eliminates duplicate `checkBrep` calls in `healBrep`.
- **Radial-Edge Cellular B-Rep Baffle Classification, Exact Solid-Angle Containment & Multi-Body Void Detection (`@barocss/cad`, #3661, PR #3664)**:
  - Keeps closed cells containing internal partial baffles as `kind: 'interior'` with accurate `baffleFaceIds`, replaces centroid containment heuristics with exact Van Oosterom–Strackee signed triangle solid-angle summation in `rePointInsideCell`, and restricts `'void'` classification to true nested cavities.
- **Sketch Graph Migration 4-Level Concentric Area, Center-Anchored Circles & Arc `equal` Rules (`@barocss/cad-model`, #3657, PR #3663)**:
  - Eliminates depth ≥ 3 concentric bore double-subtraction in `afterAreaMm2`, adds arc-center `fixed` anchoring so editing migrated `circle:radius` keeps `(cx, cy)` invariant, and maps polygon arc `equal` rules to `equal_radius`.
- **V-E-F-B Agent Actions 180° Semicircle Pipe Disambiguation, Split-Face Preservation & Carve `booleanOp` (`@barocss/cad-model`, #3653, PR #3659)**:
  - Disambiguates 180° semicircle `edge-to-pipe` sweeps via actual display edge samples, preserves explicit `nativeFaces` split-face selections under `expandCoaxial: false` in `executeDeleteFaceHealAction`, and wires `booleanOp` (`union`/`difference`) consistently in `silhouettes-to-carve`.
- **Warm MCP Session Security & Backpressure Hardening (`@barocss/cad-cli`, #3607, #3656, PR #3635, PR #3658)**:
  - Adds shared warm-session Streamable HTTP daemon with FIFO/revision concurrency guards (`#3635`), strict loopback descriptor URL validation, user-private `0o700` runtime directory + `lstatSync` symlink guards, and `503 Service Unavailable` session/queue backpressure caps (`MAX_SESSIONS`, `MAX_FIFO_QUEUE_DEPTH`).
- **Sketch Graph Driven→Driving Over-Define Guard, Driven Arc Splits & Outer/Hole `RegionRef` Separation (`@barocss/cad-model`, #3649, #3650, PR #3655)**:
  - Guards `convertConstraintToDriving` against over-defining `dof === 0` sketches, preserves DOF when splitting driven arc dimensions, separates outer-loop vs interior-hole signatures in `RegionRef` rematching, and classifies multi-match ambiguity as `AMBIGUOUS_CANDIDATES`.
- **Mesh-to-CAD Hollow Void Preservation, Acute Cliff-Fillet Root Selection & Coaxial Direct-Heal Isolation (`@barocss/cad`, #3644, #3646, #3647, PR #3654)**:
  - Preserves nested hollow void shells via 3-ray Möller–Trumbore containment parity with exact net hollow volume and honest unrecognized-facet reporting (`#3644`), fixes acute-corner root selection and solid-side marker checks in `cliff-fillet.ts` (`#3646`), and restricts coaxial direct-heal feature expansion to topologically connected face components with non-planar collateral-damage validation and multi-shell hollow support (`#3647`).
- **Sketch Graph Rollback Metadata, Sliced Holes, Point Drag & Security/Stability Hardening (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-cli`, `@barocss/viewer`, #3638, #3639, #3642, #3645, PR #3648, PR #3652)**:
  - Enforces `ownerId` + frozen kernel-hook immutability in `part-registry.ts`, caps concurrent render jobs (`MAX_CONCURRENT_RENDER_JOBS = 4`), upgrades `SketchHistory` to structural undo/redo with `canRedo`, adds Safari/WebKit IME `keyCode === 229` guard, unlocks point drag on polygons with circles/free arcs, and syncs batch rollback / hole-preserving 2D slice / corner-radius Vector Network export.
- **4-Pillar `check:kernel-invariants` CI Gate (`75/75`), Coplanar Micro-Gap Fix & `#3643` Batch Bounds (`@barocss/cad`, #3643, PR #3651)**:
  - Introduces automated 4-pillar torture & invariant CI gating (`75/75` PASS), eliminates the `1e-6..1e-5 mm` coplanar Boolean micro-gap dead-zone, and switches `booleanAnalyticBatch` to exact `brepEnclosingBounds`.
- **First-Class `RegionRef` Lineage & Sketch Graph Constraint Solver Enhancements (`@barocss/cad-model`, #3554, #3555, PR #3636, PR #3637)**:
  - Delivers driving/driven dimensions, expression variables, over-define auto-driven proposals, G1/G2 tangency, `mirrorWithSymmetry`, revolve-axis crossing detection, `split_segment` dimension migration, and 3-tier `RegionRef` rematching with zero silent substitution.

## [0.5.9] - 2026-12-14

### Highlights — Sketch Graph Ops & Lossless Migration, Unified `CadCommandRegistry`, Mesh-to-B-Rep `53/53` Oracle, V-E-F-B Agent Actions, Async Render Jobs & `view_pick` `TopoKey v2` Ray Picking
- **Persistent Async Render Jobs, `view_pick` `TopoKey v2` Ray Picking & Visual Verification Loop (`@barocss/cad-model` & `@barocss/cad-cli`, #3605, PR #3633)**:
  - Adds cross-session persistent async render jobs (`startRenderJob`, `getRenderJobStatus`, `cancelRenderJob`, `exportRenderJobPng`) with deterministic GPU-free CPU fallback rasterization and atomic `O_EXCL` PNG export, plus exact 3D ray picking (`pickViewRay`) returning analytic face normals and `TopoKey v2` signatures (`render_job_*` & `view_pick` exposed in MCP `full` tier; `core` 10-tool token budget preserved).
- **Lossless Legacy Loop Sketch → Sketch Graph Migration (`@barocss/cad-model`, #3556, PR #3632)**:
  - Adds `migrateLegacySketchToGraph`, `openSketchForEditing`, and `revertSketchGraphMigration` for `schemaVersion: 1 → 2` lossless analytic conversion (`Rectangle`, `Circle`, `Slot`, `Polygon`, `2-Vertex Curved Loop`, `Holed Multi-Loop`, `Arc`, `Cubic Bézier`, `Construction`) with automatic Green's theorem area & strict B-Rep extrude volume equivalence gating (`maxRelError <= 1e-4`), Paint Bucket `selectedRegionIds` reconciliation, and bit-exact snapshot revert.
- **Unified `CadCommandRegistry` ("Everything is a Command"), JSON Script Runner & Reverse Export (`@barocss/cad-model` & `@barocss/cad-cli`, #3604, PR #3631)**:
  - Registers 19 core modeling/inspection/export commands with strict `additionalProperties: false` JSON schemas, Levenshtein typo suggestions, atomic JSON script runner (`runCommandScript` / `run-script`), timeline-to-script reverse export (`exportDocumentToCommandScript` / `export-command-script`), and CI-enforced `docs/commands-reference.md` drift check (`pnpm check:commands`).
- **Typed Sketch Graph Local Operations Diff API & 5-Stage Validation Ladder (`@barocss/cad-model`, #3557, PR #3630)**:
  - Adds `applySketchGraphOps`, `previewSketchGraphOps`, and `applyApprovedSketchGraphOps` with per-op atomic rollback, 2D GCS constraint solving, exact analytic arc/Bézier segment splitting, Stage 4 strict B-Rep extrude validation, and structured diff/diagnostic receipts.
- **V-E-F-B Typed Agent Action Primitives, Intent-First Diagnostics & Batch Replay (`@barocss/cad-model` & `@barocss/cad-cli`, #3594, PR #3629)**:
  - Exposes typed `V-E-F-B` modeling actions with upfront parameter/topology intent diagnostics, deterministic batch replay, and atomic rollback across model and CLI/MCP surfaces.
- **`mesh.convert` Watertightness/Self-Intersection Preflight, Accuracy Report & `53/53` Closed-Form Analytic Oracle (`@barocss/cad` & `@barocss/cad-model`, #3608, PR #3628)**:
  - Hardens `meshConvert` / `mesh.convert` with watertightness & self-intersection preflight checks, explicit unrecognized cluster diagnostics, mesh-vs-B-Rep volume/area accuracy reporting, `TopoKey v2` lineage, and 5 closed-form `mesh-convert` oracle cases bringing `pnpm check:oracle` to **53/53 (100.0%)** across 14 categories.
- **Rollover-Fillet Finite Curved-Seam Reach, Multi-Shell Inner Voids & `BENCHMARKS.md` Baseline (`@barocss/cad`, PR #3627)**:
  - Adds finite analytic curved-seam reach and closed multi-shell inner void support in `rollover-fillet.ts`, plus fresh `v0.5.8` interactive kernel benchmarks in `packages/barocss-cad/BENCHMARKS.md`.
- **Plugin SPI v2 Hardening, ReDoS Guards & MCP Schema Deduplication (`@barocss/cad` & `@barocss/cad-cli`, PR #3626)**:
  - Hardens plugin SPI v2 validation, eliminates regex ReDoS vectors, and deduplicates MCP schema definitions cleanly.

## [0.5.8] - 2026-12-14

### Highlights — Delete Face & Heal Generalization, MCP Hardening (`-75.9%` Tokens), P0 TNP 2/3-Hole & `100%` Inverse Validity, Rollover-Fillet & Plugin/CLI Security Hardening
- **Delete Face & Heal Generalization (`@barocss/cad`, #3597, PR #3619)**:
  - Extracts pure Layer 0 `brep/direct-heal-analytic.ts` generalizing out-of-pattern face deletion & healing (coplanar / tilted adjacent plane extension, transverse inward-padded curved grooves, stepped ledges, and chamfer/fillet removals) with structured `KernelDiagnostic` refusal receipts for unsupported topologies while preserving existing fast paths and strict `checkBrep({ strict: true })` manifold validity.
- **MCP Server Hardening & Token Optimization (`@barocss/cad-cli`, #3606, PR #3620)**:
  - Introduces 2-tier `core`/`full` MCP tool discovery (`-75.9%` baseline token footprint), compact structured outputs, upfront parameter checking, strict workspace file-scope confinement, and atomic batch execution.
- **P0 TNP 2/3-Hole Sibling Misbinding Guard, Single-Face Sphere Auto-Heal & `100%` Inverse Validity (`@barocss/cad` & `@barocss/cad-model`, #3621, PR #3622)**:
  - Enforces `maxSingleDistanceMM` for all `near.length >= 1` and adds `isOwnedByOtherSibling` relative-BBox ownership checking in `rematch.ts` to block silent sibling stealing on both 3-hole and 2-hole (`d <= 0.25 * diag`) deletions while preserving whole-body translation healing and 10/10 Face + 10/10 Edge TNP survival; adds `isExactLoneMatch` (`0.0 mm`, `>= 0.99`) in `semantic-tnp-heal.ts` for lone single-face entities (e.g., Sphere).
  - Eliminates `{ value }` / `NaN` vertex corruption in `inverseEditResolver.ts`, gates `revolve.angle` strictly to angular end-caps, falls back cleanly on compound `+` merged faces, adds 2D non-adjacent polygon self-intersection rejection, and brings the 15-model Inverse Coverage Corpus (`#3595`) to **281/281 (100.0%)** post-edit evaluation validity (`minPostEditValidRate: 1.0`).
- **Rollover-Fillet Chained-Wave & Narrow-Face Consumption Hardening (`@barocss/cad`, PR #3623)**:
  - Emits structured `BrepError` (`diagnosticCode: 'CHAIN_WAVE_UNRESOLVED'`) instead of silently skipping lost subsequent waves (`waveTargets.length === 0`) in `chained-wave`, filters healed edges in `tryConsumeNarrowFacesAndRefillet` by support face-pair membership + selected-edge anchor + tight transverse proximity, respects `allowOverflow: false` (defaulting `allowFaceConsumption` to `allowOverflow`), and attaches exact applied edges to operation lineage.
- **Plugin Channel/Replace Gating, ShadowHarness Null-B-Rep Guard, MCP Atomic Writes & SHA-384/SVG Security (`@barocss/cad` & `@barocss/cad-cli`, PR #3624)**:
  - Enforces `strictestPluginChannel(owner.channel, spec.channel)` and `enabledChannels` gating for `PartOperationRegistry` / `onNodeRegistered` with `replace: false` default and atomic conflict rollback in `CadPluginHostV3`; blocks null/non-B-Rep candidates in `KernelOpShadowHarness`; fixes `readOnlyHint: false` on writing MCP tools and adds symlink-safe `writeAtomicBytes()`; upgrades `packagePluginForMarketplace()` to zero-`node:*` FIPS 180-4 SHA-384 SRI, adds `escapeXml()` in `renderNodeGraphSvg()`, and expands heuristic sandbox global shadows.

## [0.5.7] - 2026-12-14

### Highlights — P0 TNP Safety, Plugin Isolation, Hard-Zero Micro-Kernel Boundary & 48/48 Closed-Form Analytic Oracle
- **P0 TNP False Auto-Heal Prevention (`@barocss/cad` & `@barocss/cad-model`, #3600, PR #3612)**:
  - Enforces a positional proximity floor (`minAutoAcceptProximity = 0.40`) and real competitor-margin requirement (`competitor !== null`) in `semantic-tnp-heal.ts`, and caps lone-candidate distance in `rematch.ts` (`max(afterDiag * 0.25, 1.0)`) so deleted holes/features with a distant surviving sibling demote cleanly to `needs-review` instead of silently misbinding, while preserving whole-body translation healing and 10/10 Face (`#3576`) + 10/10 Edge (`#3588`) TNP survival.
- **P0 Plugin Static Scan Honesty & Runtime Realm Isolation (`@barocss/cad` & `@barocss/cad-cli`, #3601, PR #3611)**:
  - Reclassifies static regex scanning as honest `heuristic-lint` with explicit disclaimer (`PLUGIN_STATIC_SCAN_MODE`, `PLUGIN_STATIC_SCAN_DISCLAIMER`) and adds zero-`node:*` `worker-isolation.ts` primitives (`parseSriSha384`, `validateSriSha384`, `createPluginCapabilityEnforcer`, `createWorkerRealmHardeningPrelude`) plus hardened CLI plugin child-process isolation.
- **Layer 0 Micro-Kernel Boundary Permanent Hard Zero (`@barocss/cad`, #3599, PR #3613)**:
  - Eliminates the final 3 upward Layer 0 → `features/` imports (`brep/direct-heal.ts`, `nurbs/surfaces/piecewise-rational-loft.ts`) and locks all 6 Layer 0 directories (`core`, `brep`, `nurbs`, `intersect`, `blend`, `mesh`) permanently at **HARD ZERO (`0`)** in `scripts/check-microkernel-boundary.mjs` (`legacyFeatureEdges: []`, `@barocss/cad` `runtime-sccs=0`, `upward-layer=33`).
- **48/48 Closed-Form Analytic Oracle Verification Suite (`docs/oracle.md`, #3602, PR #3616)**:
  - Adds `pnpm check:oracle` (`scripts/oracle-suite.mjs`, `scripts/check-oracle.mjs`, `scripts/check-oracle.test.mjs`) verifying **48/48 (100.0%)** deterministic reference parts across 13 operation categories (`primitives`, `extrude`, `revolve`, `sweep`, `loft`, `fillet`, `chamfer`, `shell`, `boolean`, `draft`, `pattern`, `sheet-metal`, `carve`) against exact closed-form volume (`max rel err 3.26e-11`), surface area (`8.25e-9`), centroid (`8.74e-10 mm`), bbox (`7.11e-15 mm`), and strict `checkBrep` validity in CI.
- **ShadowHarness Real-Op Routing & Promotion Gate (`@barocss/cad`, #3596, PR #3614)**:
  - Tightens `KernelOpShadowHarness` parity metrics (volume drift ratio, Hausdorff, TopoKey Jaccard, mandatory corpus certification for `override`), wires live shadow routing (`runShadowFillet`/`runShadowBoolean`/`runShadowCarve`), and adds `packages/barocss-cad/scripts/check-shadow-promotion.mjs`.
- **Inverse Class 1 (`+0`) Coverage Corpus Suite (`@barocss/cad-model`, #3595, PR #3615)**:
  - Adds a 15-model, 338-probe face + edge coverage suite (`inverseEditResolverCoverage.ts`) with ranked fallback telemetry and CI regression thresholds (baseline: **80.8%** overall `+0`, **84.1%** face `+0`, **98.6%** post-edit validity).
- **`evaluate.ts` → `FeatureNodeRegistry` Evaluate Slot Ratchet (`@barocss/cad-model`, #3598, PR #3617)**:
  - Migrates 17 built-in node kinds and 15 open-surface STEP checks into extensible `FeatureNodeEvaluateSlot` hooks (`engine/evaluateNodeHooks.ts`) so custom `CadPluginV3` nodes share the exact evaluation dispatch path as built-ins.

## [0.5.6] - 2026-12-14

### Highlights — Multi-Edge Fillet (`3.86×` Faster) & 3-View Carve + Soft-Fillet (`2.46×` Faster) Kernel Optimization
- **Exact Analytic Stokes Volume Fast-Path (`@barocss/cad`, #3591, PR #3592)**:
  - Adds internal `brepSignedVolumeFast` (`brep/solid-mass.ts`, WeakMap-cached, `API_SURFACE_ZERO_DRIFT`) computing exact signed volume via 1D Stokes/divergence boundary integrals (`G8` Gauss–Legendre on curved edges, closed-form on straight edges) for polyhedral, faceted, planar, cylindrical, conical, and sub-hemisphere spherical faces — eliminating centroid, 3×3 inertia, `transformBrep` cloning, and dual-resolution `q=8`/`q=16` Richardson tessellation from `rolloverSafeVolume` (`blend/rollover-fillet.ts`) and `trySoftCarveFillet`/`carveSolidFromViews` (`features/silhouette-carve.ts`), with automatic exact fallback for general NURBS/tori/>180° spheres (`ΔV <= 2.0e-6 mm³` vs `brepMassProperties`).
- **Analytic/NURBS Boolean Hot-Loop Allocation & Evaluation Elimination (`@barocss/cad`, #3591, PR #3592)**:
  - Adds single-span clamped Bézier fast-paths (`deg = 1..3`) and same-`(u, v)` output caching in `surfaceEvaluatorInto` & `surfaceD1Into` (`core/math.ts`), zero-allocation scalar `revolutionCoords`/`patchMarginXYZ` (`surface-revolution.ts`), scalar `arcAt`/`wrap`/`to2XYZInto` (`analytic-surface.ts`), tight 3D circle AABB early rejection + single-pass `patchIntervals`/`betweenSamples` + zero-alloc `.into` evaluators + analytic arc/line derivatives & linear Newton warm-start + fast shell-sign divergence integration (`analytic-boolean.ts`), and reusable scratch chord-AABB buffers + `segAtInto` (`curved-arrangement.ts`).
  - Certified via `KernelOpShadowHarness` (`shadow-compare`, `PROMOTE_CANDIDATE`, `faceCountDelta = 0`, `edgeCountDelta = 0`, `|ΔV| < 1e-4 mm³`, 100% strict manifold PASS): 12-edge Body Fillet (`60×40×12`, `R1.5`) drops from `406.8 ms → 105.5 ms` (`min 100.8 ms`) and 3-View Carve + Soft-Fillet (`R1.5`) drops from `142.3 ms → 57.8 ms` (`min 53.8 ms`), with zero regression on fast paths.

## [0.5.5] - 2026-12-14

### Highlights — Edge-Level `TopoKey v2` TNP Survival (100%) & Layer 0 Micro-Kernel Boundary Burn-Down (`52 -> 3`)
- **Edge-Level `TopoKey v2` TNP Survival Hardening (`@barocss/cad` & `@barocss/cad-model`, #3588, PR #3589)**:
  - Extends `semantic-tnp-heal.ts` (`areCoaxialSeamTwins`, `captureEdgeSignatureFromIndex`, `scoreSemanticCandidate`) and `rematch.ts` to cover 3D edges (`fillet`, `chamfer`, `sheet-flange`, `direct-move-edge`, `dogbone`) with optimal 2-face normal pairing (`<= 15°` draft tilt tolerance), coaxial seam-split circular rim equivalence (`nativeCircle.centre`/`normal`/`radius`), and an incident-face-normal guard preventing opposite-side misbinding on large translations/stretches.
  - Verified by a permanent 10-scenario Edge TNP Survival CI regression suite (`topokey-v2-edge-tnp-survival-3588.test.ts`: **10/10 = 100%** survival under BOTH real kernel names and forced edge renumbering).
- **Layer 0 Micro-Kernel Boundary Ratchet Burn-Down (`@barocss/cad`, #3588, PR #3589)**:
  - Splits `encodeBinaryStl` out of `features/extruded-profile-solid.ts` into pure Layer 0 `brep/profile-loop-core.ts` and migrates 11 pure geometric helper modules into `core/` & `brep/` with 100% backwards-compatible shims (`API_SURFACE_ZERO_DRIFT`).
  - Permanently locks `core/`, `brep/`, `intersect/`, and `mesh/` at **HARD ZERO (`0`)** upward imports in `scripts/check-microkernel-boundary.mjs`, burning the ratchet baseline down from **52 -> 3** edges (`-94.2%`) and dropping `@barocss/cad` `check:deps` `upward-layer` from **62 -> 34** (`runtime-sccs=0`).

## [0.5.4] - 2026-12-13

### Highlights — `.bcad` Plugin Auto-Resolve, Offline Cached B-Rep Fallback & Official `CadPluginV3` Domain Packs
- **`.bcad` Plugin Node Auto-Resolve & Cached B-Rep Read-Only Fallback (`@barocss/cad-model/doc` & `/engine`, #3583, PR #3584)**:
  - Adds `ensureNodePluginsLoaded(doc, resolver, options)`, `findMissingPluginNodes`, `extractPluginNamespace`, `collectPluginFallbackDiagnostics`, and `pluginEvaluationKeySuffix` to auto-load official/local plugin namespaces (`parts:*`, `sheet:*`, `frames:*`, `plugin:*`) before evaluation with per-provider deduplication and automatic snapshot cache busting.
  - Adds `pluginId` and `fallbackSnapshot` (`PluginNodeFallbackSnapshot`) to `NodeExtras`, preserves plugin nodes cleanly through `readStudioDoc` `.bcad` round-trips with strict `checkBrep({ strict: true })` validation, and gracefully degrades missing/offline plugin nodes to read-only cached B-Rep geometry with structured `PLUGIN_MISSING_READONLY` diagnostics on `EvalResult.pluginDiagnostics` + `BodyResult.readOnlyPluginFallback` while keeping all sibling features 100% intact.
- **Official `CadPluginV3` Domain Pack Manifests & Permanent Layer 0 Micro-Kernel Boundary Gate (`@barocss/cad-{parts,sheet,frames}`, #3585, PR #3586)**:
  - Exports `cadPartsPluginV3` (`@barocss/cad-parts`), `cadSheetPluginV3` (`@barocss/cad-sheet`), and `cadFramesPluginV3` (`@barocss/cad-frames`) (`channel: 'stable'`, `contributes: { nodes, actions }`) for dynamic registration/disposal on `CadPluginHostV3` and `.bcad` auto-resolve (`parts:hex-standoff`, `sheet:plate`, `frames:corner-bracket`) with 100% backwards compatibility for all direct exports.
  - Enforces Layer 0 micro-kernel purity permanently in CI via `pnpm check:microkernel` (`scripts/check-microkernel-boundary.mjs`), forbidding upward imports from `packages/barocss-cad/src/{core,brep,nurbs,intersect,blend,mesh}` into `part/`, `io/`, domain packages, or new `features/` edges beyond the monotonic ratchet baseline (`scripts/microkernel-boundary-baseline.json`).

## [0.5.3] - 2026-12-13

### Highlights — Phase 3 Kernel Evolution: TopoKey v2 TNP Rematch, Unified Plugin SPI v3 & Direct <-> Parametric InverseEditResolver
- **TopoKey v2 TNP-Immune Rematch (`@barocss/cad` & `@barocss/cad-model`, #3576, PR #3579)**:
  - Calibrates `TOPOKEY_V2_HEAL_DEFAULTS` (`minConfidence: 0.72`, `minMargin: 0.04`, `maxTiltDeg: 15`) with coaxial seam-split cylinder equivalence in `semantic-tnp-heal.ts` and `15°` tilt tolerance in `lineageResolve.ts`.
  - Wires `TopoKey v2` live into `rematchNames` (emitting structured `tnpReviewQueue` receipts with `auto-healed` / `needs-review` / `unrecoverable` status while strictly preserving genuine-ambiguity refusals), verified across a 10/10 TNP Survival CI regression suite under both real kernel names and forced face renumbering.
- **Unified `CadPluginV3` SPI, `FeatureNodeRegistry`, and `KernelOpShadowHarness` (`@barocss/cad/plugin` & `@barocss/cad-model/doc`, #3577 / #3562, PR #3580)**:
  - Introduces the browser/Worker-safe `CadPluginV3` contract (`PLUGIN_SPI_V3_VERSION = 3`, `defineCadPluginV3`, `CadPluginHostV3`) composing 4 orthogonal slots (`nodes`, `actions`, `views`, `kernelOps`) with runtime channel gating (`stable` | `lab` | `experimental`), V-E-F-B contextual action lookup, atomic rollback on registration conflict, and 100% backwards-compatibility with v2.
  - Centralizes feature node capability metadata in `FeatureNodeRegistry` (`isBodyRootNode`, `getNamedRefSpec`, `remapRegisteredNodeRefs`, `attachCadPluginV3ToModelRegistry`), replacing duplicated `node.kind` chains in `graph.ts`, `rematch.ts`, `references.ts`, and `renumber.ts`.
  - Adds `KernelOpShadowHarness` (`baseline` | `shadow-compare` | `override`) with strict `checkBrep({ strict: true })` and volume/face/edge/latency diffing (`PROMOTE_CANDIDATE` | `BLOCKED_NON_MANIFOLD_OR_CRASH` | `BLOCKED_VOLUME_DRIFT`), always returning the safe baseline B-Rep in `shadow-compare` mode.
- **Direct <-> Parametric `InverseEditResolver` (`@barocss/cad-model/engine` & `/app`, #3578, PR #3581)**:
  - Exports `resolveDirectEditInverse(doc, target, delta, options)` classifying 3D direct drags into Class 1 (`EXACT_PARAMETRIC_INVERSE`, `+0` history bloat across extrude caps/rect walls/polygon edge normal shift/circle & hole radius/fillet radius/revolve angle/standalone `sweep-curve` section), Class 2 (`MULTI_CANDIDATE_INTENT` with primary parametric + alternate Direct Offset patches & i18n keys), and Class 3 (`DIRECT_DELTA_FALLBACK`, `+1` safe `offset-face`), verified across 10 real-kernel scenarios to `<= 1e-6 mm` with 1-step Undo round-trip.

## [0.5.2] - 2026-12-13

### Highlights — Direct Body Fillet/Chamfer, Direct Face Revolve & Multi-View Carve Hardening
- **Single-Body Selection in `fillet` & `chamfer` (`@barocss/cad-model`, #3569, PR #3570)**: Selecting a single solid body automatically resolves all sharp, filletable edges (`sharpEdgesOfBody`) while preserving `edges > faces > bodies` precedence, refusing `faceted` / `sheet` / multi-body selections, and safely clamping default radius/distance using both `thinWallThicknessOf` and shortest edge span (`minEdgeLen * 0.25`, floor `0.5 mm`).
- **Direct Planar Face Selection in `revolve` (`@barocss/cad-model`, #3571, PR #3572)**: `revolveCommand` now accepts a single planar face directly via `extrudeProfile(ctx)` (emitting the extracted face sketch node before `revolve`), selects a safe non-self-intersecting default boundary-edge hinge or exterior offset (`safeFaceRevolveAxis`) so the first preview immediately builds a strict manifold solid, exposes all 4 operations (`Join`, `New Body`, `Cut`, `Intersect`), and preserves custom straight-edge picking and curved-face refusals.
- **`carve-views` Kernel Hardening (`@barocss/cad` & `@barocss/cad-model`, #3573, PR #3574)**:
  - Remaps `carve-views.views[]` indices cleanly across `renumber` / `deleteFeature` / `remapNodeReferences` and registers `carve-views` in `chat/features` `SPECS`.
  - Allows decimal `softFilletRadius` (`0..100 mm`, e.g. `0.8`, `1.5`, `2.5`) in `editFieldsCore` and upgrades `trySoftCarveFillet` with healed non-tangent chain ordering and greedy per-chain resilient waves verified by strict B-Rep checks and volume/face deltas.
  - Stabilizes coincident-tangent boundary touches in `carveSolidFromViews` (trying alternate exact 3-view orderings and microscopic outward clearance recovery) so equal-width curved silhouettes carve valid strict manifold solids.

## [0.5.1] - 2026-12-13

### Highlights — 2D/3D Sketch Curves, Multi-View Silhouette Carving, Projection & Manufacturing Suite
- **First-Class 3D Spatial Curves & Corner Fillets in 3D Skeletons (#3564, PR #3566)**: Backward-compatible `skeleton.curves` (`line` / `arc` / `cubic-bezier`), 3D De Casteljau subdivision, exact planar 3D tangent corner fillets (`fillet3DCorner`), 3D workplane direct bending, degree-2 heal-delete, and exact rational degree-3 NURBS path export (`skeletonPathToSweepCurve`) directly feeding `sweep-curve` / `sweepSolid` / `loft` / `frame`.
- **Pure 2D Sketch Computational Geometry & Vector-Network Math Modules (#3563, PR #3565)**: Upstreams `analyticFillet.ts` (Line–Line/Line–Arc/Arc–Line/Arc–Arc including 270° major arcs), `cubicBezierMath.ts` (De Casteljau, tight derivative-root bounds, Bolton G1 biarcs, RDP, Schneider + Newton-Raphson), `cornerSmoothingG2.ts` (convex-hull-clamped G2 squircles with `< 0.01 mm` drift), `outlineStroke.ts` (exact concentric arc offsetting), `shapeBounds2d.ts` (cardinal arc & Bézier bounds, `slotToEditablePolygon`, analytic transforms), and `vectorNetworkOps.ts` (topological graph ops, 1-click arc-preserving `sliceSketchShapes`, `< 0.05 mm²` Boolean sliver filter) into `@barocss/cad-model/sketch`.
- **Multi-View Silhouette Carving (#3560, PR #3561)**: `carveSolidFromViews`, `projectedCurveFromViews`, and parametric `carve-views` feature & Doc Node for exact watertight B-Rep solid carving from 2–3 orthogonal/oriented 2D sketch profiles (including smooth Cubic Bézier / NURBS loops) with resilient optional soft-carve fillets.
- **Exact Cubic Bézier / NURBS Edges in Closed Sketch Profiles (#3558, PR #3559)**: First-class `Polygon.beziers` preserved losslessly across `VectorNetwork`, `autoRegions`, `profileOf`, `reopen`, B-Rep `Extrude`, `Revolve`, and `Sweep`.
- **Technical Drawings & Projection (`@barocss/cad-projection`)**:
  - Auxiliary, stepped, aligned, and broken-out section views (#3449, PR #3551).
  - First-class hole tables, bend tables, PCD centerlines, ordinate dimensions, and revision clouds (#3448, PR #3546).
- **Advanced Modeling, Surfacing, Assemblies & Manufacturing**:
  - Full 3D curve sketcher & surface-constrained 3D solver (#3470, PR #3547).
  - Variable-pitch, tapered, barrel, and multi-start helices & twist-law sweeps (#3471, PR #3540).
  - 3D parametric equation surfaces and medial-axis V-carve engraving (#3474, PR #3539).
  - SubD bridge loops, live mirror symmetry, crease brush, and B-Rep face-to-SubD roundtrip (#3499, PR #3550).
  - Exact B-Rep mold core/cavity/side-core tooling split (#3450, PR #3548).
  - Streaming Part-21 STEP byte indexer & parallel solid import (#3472, PR #3549).
  - Kinematic mechanical mate couplers (gear, rack-pinion, screw, belt, cam) and width/slot mates (#3444, PR #3538).
  - Slicer-grade multi-body `.3mf` exporter and tessellation quality presets (#3482, PR #3537).

## [0.5.0] - 2026-12-13

### Highlights — Core B-Rep, Direct Editing, Planar Vector Network 2D Sketch & Kernel Architecture
- **Planar Vector Network & 2D Sketch Booleans (#3513, PR #3526)**: Bézier/Spline planar curve arrangement auto-regions, arbitrary-degree branching vertices, direct Arc/Bézier segment bending, non-destructive corner radii, Smart/Heal-Delete, and 2D Sketch Booleans (`Union`, `Subtract`, `Intersect`, `Exclude` — live non-destructive & `Flatten`).
- **Core B-Rep Solid & Sketch Hardening**:
  - Tolerant B-Rep modeling & unified general NURBS–NURBS / tangent-coincident SSI Boolean solver (#3489, PR #3515).
  - Roll-Over / Overflow fillets & post-Boolean intersection-edge fillet healing (#3485, PR #3508).
  - Full-Round (3-Face), Chord-Width / Conic-Rho (`ρ`), and Setback multi-edge vertex blends (#3447, PR #3509).
  - Shell / Offset-solid self-intersection resilience & degenerate-face collapse (#3486, PR #3507).
  - Curved-surface start/end conditions (`From-Surface`, `Up-To-Next`, `Up-To-Surface`, `Offset-From-Surface`) (#3490, PR #3512).
  - General Draft engine (neutral-plane tangent propagation, 3D parting-line & fillet-aware draft) (#3491, PR #3518).
  - Production Loft & Sweep controls (`G1/G2` end tangency weights, multi-guide rails, twist-free sync) (#3492, PR #3519).
  - Non-destructive B-Rep face imprinting (`imprintCurvesOnFace`) (#3473, PR #3521).
  - Sketch dimension flip-prevention barrier (#3483, PR #3510), everyday sketch quartet (`Extend`, `Mirror`, `Project`, `Copy/Paste`) (#3484, PR #3511), master-sketch multi-region extrude & circular pattern (#3493, PR #3514).
  - Semantic TNP broken-reference auto-heal (#3462, PR #3520), native Part/Assembly Configurations & Design Tables (#3445, PR #3522), and Plastic Enclosure Feature Suite (#3442, PR #3488).
- **Direct Editing & STEP Healing**:
  - Imported STEP feature recognition, resize & defeaturing (#3443, PR #3506).
  - Topology-changing local face move/tilt/draft with automatic `Un-Fillet → Edit → Re-Fillet` loop (#3487, PR #3496).
  - Imported STEP/IGES B-Rep heal, gap stitch, sliver removal & analytic surface simplification (#3494, PR #3516).
  - Smart multi-face direct editing (`Same-Radius / Co-Planar / Symmetric`) & 1-click Delete-and-Patch (#3495, PR #3517).
- **Class-A Surfacing & Hybrid B-Rep**:
  - N-sided (`3, 5, 6+`) `G1/G2` Fill/Patch surface (#3446, PR #3527), Untrim Face / `G2` Extend / Match Surface (#3452, PR #3528).
  - SubD → exact minimal-patch NURBS B-Rep with continuous creases & Gregory caps (#3497, PR #3533).
  - Convergent B-Rep × Mesh modeling & 3D scan `meshToBrep` reverse engineering (#3498, PR #3534).
- **Foundational Kernel Architecture**:
  - Non-manifold & Cellular B-Rep (`Weiler Radial-Edge`) (#3500, PR #3530), Copy-on-Write structural-sharing B-Rep & `O(1)` rollmarks (#3501, PR #3532), canonical periodic seam & polar singularity normalization (#3502, PR #3523), kernel-wide exact predicates & `SoS` (#3503, PR #3524), edge-first watertight co-tessellation (#3504, PR #3525), and Differentiable B-Rep analytic Jacobians (#3505, PR #3535).
- **Pre-v0.5.0 Quality, Interop & Manufacturing**:
  - 50-part industrial corpus gate & 15-file foreign CAD dialect STEP/IGES corpus (#3431, #3438), IGES 5.3 Type 124/142/144 B-Rep import (#3439), 500-occurrence assembly solver & WebGPU compute culling (#3440), backward-compatible `.bcad` schema migration + `.bcad.bak` (#3480, PR #3529), and 1-click clean 1:1 Laser-Cut DXF export (#3481, PR #3531).

## [0.4.0] - 2026-12-12

Minor release across all **13 publishable MIT SDK packages** (`#3426`–`#3429`): ships the zero-clone external plugin developer CLI, MCP auto-discovery of `@barocss/cad/plugin` v2 tools, the optional `target` / `studioUi` Studio Extension SPI, and Wave B kernel hardening (assembly interference classification, STEP periodic trims, thin-lens Booleans). No breaking API changes.

### Added

- **Zero-clone external plugin developer CLI (`@barocss/cad-cli`)** (`#3426`):
  - `barocss-cad plugin init` scaffolds a standalone `@barocss/cad/plugin` v2 package, `barocss-cad plugin verify` validates manifest / params / MCP schemas and runs the plugin's operations headlessly, and `barocss-cad plugin dev [dir] --port 4173` serves the plugin on a loopback-only local dev server.
- **MCP auto-plugin tool discovery & execution (`@barocss/cad-cli`)** (`#3427`):
  - The `barocss-cad mcp` server auto-discovers locally installed `@barocss/cad/plugin` v2 plugins, exposes every `mcp`-declared operation as an MCP tool (JSON Schema 2020-12 from `toMcpToolSchemas()`), validates arguments with `validateParams()`, and executes them through `evaluateCadPart`.
- **Studio Extension SPI on `CadPluginManifest` (`@barocss/cad/plugin`)** (`#3429`):
  - Optional `target: 'universal' | 'studio'` (defaults to `'universal'`) and `studioUi: { panelId, title, slot: 'right-drawer' | 'bottom-panel' | 'modal', capabilities: StudioBridgeCapability[], iframeEntry? }` with `StudioBridgeCapability = 'selection:read' | 'mesh:import' | 'feature:insert' | 'document:export'`.
  - Strictly validated and frozen by `defineCadPlugin()` (`panelId` pattern, non-empty `title`, known `slot` / `capabilities`, and `iframeEntry` rejects `javascript:` / `data:` / `vbscript:` URIs). New types: `CadPluginTarget`, `CadPluginStudioUi`, `StudioUiSlot`, `StudioBridgeCapability`.
- **Assembly interference classification (`#29179`, `@barocss/cad/assembly`)** (`#3428`):
  - `checkAssemblyInterference` labels every pair `clear` / `contact` / `intentional` / `collision`, accepts declared `options.intentional` allowances (`press-fit`, `fastener`, `thread`, `weld`, `other` with `maxVolumeMm3` / `maxDepthMm`) and `options.inferPressFitMaxDepthMm`, and reports per-pair `interferenceDepthMm` (mean depth `2·V/A`) plus `hasCollision`, `collisionPairCount`, `intentionalPairCount`, and `totalCollisionVolumeMm3`.

### Fixed & Hardened

- **STEP periodic trims (`#30287`)** (`#3428`): the importer now derives cylinder / cone / sphere / torus and extrusion / revolution surface angular extents from boundary coverage, not sample gaps. This fixes 330°–359° D-shafts and seam-crossing trims, and flips 3 thread-bolt STEP round-trips from refused to OK.
- **Thin-lens Booleans (`#30866`)** (`#3428`): near-tangent circle crossings are split at both points, near-coincident opposite edges are stitched, and rim-landing self-touch probes are re-sampled. Cylinders overlapping by 1–30 µm across a seam now give valid union, difference, and intersection with exact volumes.
- **Importer budget defaults (`#30836`)** (`#3428`): STEP `maxBytes` 128 MiB / `maxEntities` 2,000,000 and STL `maxBytes` 256 MiB, back in line with the part-layer D49 size caps.
- **Conformance coverage (`#30951`, `#28905`)** (`#3428`): new tests lock in torus-tangent cylinder cuts and boss-foot fillets beside rounded plate corners.

## [0.3.1] - 2026-12-12

Wave A patch release across all **13 publishable MIT SDK packages** (`#3423`–`#3424`): ships the backwards-compatible **`@barocss/cad/plugin` v2** Declarative Plugin Contract & External Catalog Provider SPI, far-origin 2D precision anchoring, configurable importer safety budgets with structured `KernelDiagnostic`s, and self-intersecting Sweep/Loft rail validation.

### Added

- **`@barocss/cad/plugin` v2 Declarative Plugin Contract & External Catalog Provider SPI** (`#3423`):
  - `PLUGIN_SPI_VERSION = 2`, `CadPluginManifest`, `PluginUiSpec`, `PluginMcpSpec`, `PluginGizmoSpec`, and 8-kind `PluginParamSchema` (`length`, `angle`, `integer`, `number`, `boolean`, `enum`, `string`, `selection`) with `validatePluginParams()` & `pluginParamsToJsonSchema()` (`JSON Schema 2020-12`).
  - `defineCadPlugin()` (atomic `register()` with partial-failure rollback, idempotent disposer, `validateParams()`, `toMcpToolSchemas()`) & `CadPluginRegistry` with 100% v1 `definePartOperation` backwards compatibility.
  - Async/cacheable external catalog & rule-pack SPIs: `PartCatalogProvider`, `ProfileCatalogProvider`, `SheetBendTableProvider`, and `DfmRulePack` (`register*` / `unregister*` / `get*` / `list*`).

### Fixed & Hardened

- **Far-Origin 2D Area & Centroid Precision (`#29898`)** (`#3424`):
  - Anchored 2D shoelace & circular-arc area/centroid sums to `p0` in `packages/barocss-cad/src/analysis/profile-similarity.ts` and `packages/barocss-cad-model/src/engine/geom2.ts`, eliminating catastrophic cancellation at `1e6–1e7 mm` off-origin.
- **Configurable File Importer Safety Budgets (`#30836`)** (`#3424`):
  - Added optional `maxBytes` & `maxEntities`/`maxTriangles` limits emitting structured `KernelDiagnostic` (`measured`, `limit`, `unit`, `recoveryHint`, `context.howToRaise`) across STEP (`STEP_BUDGET_EXCEEDED`), IGES (`IGES_BUDGET_EXCEEDED`), DXF (`DXF_BUDGET_EXCEEDED`), Binary/ASCII STL (`STL_BUDGET_EXCEEDED`), and 3MF (`THREEMF_BUDGET_EXCEEDED`).
- **Self-Intersecting Sweep & Crossing Loft Guide Rail Validation (`#30698`)** (`#3424`):
  - Detects and refuses self-intersecting Sweep paths (`SELF_INTERSECTING_RAIL`) and crossing Loft guide rails (`CROSSING_GUIDE_RAILS`) with 3D crossing `location` and actionable `recoveryHint`.

## [0.3.0] - 2026-12-12

Official Milestone 3 stable release spanning **50 merged PRs (`#3370`–`#3421`)** across all **13 publishable MIT SDK packages** (consolidating `0.3.0-beta.1` and `0.3.0-beta.2`): delivers all **6 / 6 SDK Master Queue pillars** (Declarative Topology Selector DSL, Parametric Assembly Constraint Solver SDK, 1-Call 6-Process Manufacturing DFM & Quote SDK, Production 2D Engineering Drawings, Three.js & React Three Fiber Zero-Boilerplate CAD Bridge, and `10,000`-Seed Deterministic Kernel Fuzzer + Edge/Cloudflare Workers Multi-Runtime Guard), Layer 2 Direct Manipulation & Instant3D reverse-edit, `overflow: 'auto'` fillet/chamfer face consumption, 40-geometry engine hardening (`0` hangs, `0` invalid B-Reps, `-91%` false positives), `5.3×` faster multi-tool Booleans, and `-99.8%` tree-shaking bundle budgets.

### Added

- **Declarative Topology Query & Fluent Selector DSL (`@barocss/cad/api`, Item #1)** (`#3414`):
  - `selectBody`, `selectFaces`, and `selectEdges` with typed `.convex()`, `.concave()`, `.smooth()`, `.sharedBy()`, `.outerLoopOf()`, `.tangentChain()`, and analytic radius/area/length filtering, plus `draft()` and `offsetFace()` on fluent `Part`.
- **Parametric Assembly Constraint Solver SDK (`@barocss/cad/assembly`, Item #2)** (`#3415`, `#3421`):
  - `createAssembly` / `solveAssembly` supporting all 6 core mechanical mates (`rigid`, `coincident`, `concentric`, `distance`, `revolute` with limits, `slider` with travel/spin limits), kinematic `drives`, exact Boolean `checkAssemblyInterference`, `measureMinClearance`, hierarchical `generateAssemblyBom` (`indented` / `flat` / `per-parent` `#30863`), `computeExplodedTransforms`, and AP242 `exportSolvedAssemblyStep` / `importAssemblyFromStep`.
- **1-Call Manufacturing DFM & Automated Quote SDK (`@barocss/cad-cae/dfm`, Item #3)** (`#3416`):
  - `analyzeDfm(brepOrPart, options)` + `DFM_PROCESS_DEFAULTS` across all 6 processes (`cnc-3axis`, `cnc-5axis`, `injection-mold`, `sheet-metal`, `fdm-3dp`, `sla-3dp`) with rolling-ball inscribed-sphere wall thickness, face/edge/3D-point-localized findings, manufacturability score (`0..100`), and itemized `1 / 10 / 100` quantity pricing tiers.
- **Production 2D Engineering Drawing Completion (`@barocss/cad-projection`, Item #4 & Waves 11–13)** (`#3384`, `#3388`, `#3396`, `#3403`, `#3407`, `#3408`, `#3417`):
  - Circular/rectangular Detail Views (`DETAIL A · SCALE 2:1`), `#30863` Assembly BOM tables, automatic non-overlapping Balloon Callouts, ISO 128 material Section Hatching (`steel`, `aluminum`, `plastic`, `brass`, `generic`) with exact inner-hole clipping, flexible `parseDrawingScale` (`#29972`), configurable `dimensionTextHeightMm` (`#30687`), tangent-arc Break Views (`@barocss/cad-projection/break-view`, `#30806`), dome/sphere apex silhouette extrema (`#30807`), `renderDrawingSheetSvg`, `DrawingSheet breakView`, MCP/CLI export parity, AP242 semantic PMI + PDF GD&T Feature Control Frames, and `renderEngineeringReportPdf`.
- **Three.js & React Three Fiber Zero-Boilerplate CAD Bridge (`@barocss/cad-interop/three`, Item #5)** (`#3418`):
  - `createThreeCadMeshData`, `buildThreeCadGroup`, leak-free `updateThreeCadGroup`, idempotent `disposeThreeCadGroup`, O(log N) `resolveThreeFaceHit` / `resolveThreeEdgeHit`, zero-allocation `highlightThreeFace`, and framework-agnostic `createR3fCadBinding` with crisp B-Rep model edge `LineSegments` and deduplicated R3F pointer handlers.
- **`v1.0.0 GA` Enterprise Assurance — 10,000-Seed Fuzzer & Edge/Multi-Runtime Guard (Item #6)** (`#3419`):
  - `packages/barocss-cad/scripts/fuzz-kernel.mjs` (`pnpm fuzz:kernel`): `10,000/10,000` deterministic sweep across primitives, Booleans, modifiers, and STEP/IGES/DXF/STL parsers (`0` uncaught crashes, `0` invalid B-Reps, `0` hangs).
  - `scripts/check-edge-runtime.mjs` (`pnpm check:edge-runtime`): verifies `12/12` browser/edge SDKs bundle with `0` `node:*` imports (`--platform=browser --conditions=workerd`) and pass a full 5-stage CAD pipeline inside a strict Worker-like `node:vm` sandbox.
- **Layer 2 Direct Manipulation, Instant3D Provenance & 5 MCP Tools** (`#3395`, `#3398`):
  - Kernel `classifyEdgeDrag`, `directMoveEdges`, and exact conical frustum direct modeling (`@barocss/cad`); document-level `directMoveEdge`, `directMoveFace`, `directResizeCylinder`, `resolveEntityProvenance`, `applyInstant3dEdit`, 64-sided prisms (`@barocss/cad-model`), and 5 headless MCP tools (`move_edge`, `move_face`, `resize_cylinder`, `inspect_entity_provenance`, `edit_upstream_feature`).
- **Smooth Face-Consumption Overflow (`overflow: 'auto'`) & Selective 2D/3D Edge Extrude** (`#3399`, `#3400`, `#3401`):
  - Automatic `overflow?: 'auto' | 'none'` cleanly consuming narrow adjacent bevels/fillets in kernel, `.bcad` nodes, schemas, and MCP, plus per-edge `edgeIndices` filtering on `surface-extrude`/`thin-extrude` and direct 3D body edge extrusion.
- **External FEA/CFD Solver Bridges, Modal/Buckling FEA, WebGPU PCG & Midsurface Joints** (`#3373`, `#3378`, `#3388`, `#3390`):
  - Pure-TS CalculiX / OpenFOAM / Elmer solver bridge SPI, deterministic Pareto DoE design sweeps, 3D modal & linear buckling FEA, live WebGPU matrix-free structural PCG, midsurface L/T/X joint analysis, and MCP `--step-log` JSONL audit logging.
- **Standard Parts, 56 EN/AISC Frame Catalogs, Named Anchors, Plugin SPI & Wave 12–14 Kernel Expansion** (`#3370`, `#3372`, `#3376`, `#3385`, `#3392`, `#3394`, `#3406`, `#3409`, `#3410`, `#3411`):
  - Stable `@barocss/cad/plugin` SPI, anchored mechanical parts (`@barocss/cad-parts`), 56 EN/AISC structural frame profiles + CSV/JSON cut lists (`@barocss/cad-frames`), per-bend-radius sheet recognition (`@barocss/cad-sheet`), WebGL2/2D/SVG fallback + SSR safety in `@barocss/viewer` & `@barocss/cad-react`, consolidated `@barocss/cad-interop` subpaths (`62 → 10`), IGES open sheets, O(1) scoped anchor/face lookups, `hostUi` SPI, 3+ rail single-wall loft, exact analytic closed sweeps, scaled ellipsoid shells, 3D arc-corner pipes, pointed-cone chamfers, and verified tree-shaking budgets.

### Fixed & Hardened

- **40-Geometry Engine Matrix & Wave 15 Kernel P0/P1 Hardening (`0` Hangs, `0` Invalid B-Reps, `-91%` False Positives)** (`#3401`, `#3402`, `#3403`, `#3404`, `#3412`, `#3413`):
  - **Hangs `3 → 0` & Invalid B-Reps `33 → 0`**: Compact `open-bezier` biarc walls (`84 → 20` faces), `O(N)` prismatic curved-extrusion shell (`192`-arc `sketch:ellipse` shell `>35s → <2 ms`), early `MAX_GENERAL_SHELL_SLABS` fast-fail, zero-sliver `planarBoolean` & single-body upright strict-validity fallbacks, exact multi-cylinder pipe manifold cavity shell (`bool:cyl+cyl-tee`), and pocket-wall fillet wave cohesion.
  - **Wave 15 P0/P1 & TNP Regen**: Drafted ellipse shell, macro `5,000 mm` shell, surface trim/extend, revolved thicken, grazing/tangent Booleans, Attached Rib TNP survival on upstream XY stock resizes (`chain08`), and non-empty `FriendlyError` detail guarantees.
  - **Command-Layer False Positives `545 → 49` (`-91%`)**: Pre-qualified `Offset Face` (`378 → 0 FP`), `Draft`, `Shell`, smart interior `Hole` defaults, non-extreme Boolean ledge `Extrude`, and thin-wall shelled body `Fillet`/`Chamfer` default radius clamping.
- **STEP Parser Crash Hardening** (`#3419`):
  - Hardened `packages/barocss-cad/src/io/step-import.ts` (`refNo`, `num`, `list`, `flag`, `pointOf`, `dirOf`) so malformed/truncated STEP payloads emit structured `BarocssError` refusals instead of uncaught `TypeError`s.
- **Kernel Performance & Geometric Precision** (`#3374`, `#3375`, `#3377`, `#3379`, `#3380`, `#3383`, `#3386`, `#3387`, `#3389`, `#3391`, `#3393`, `#3397`):
  - `5.3×` multi-tool Boolean batching & 2D BVH speedup, exact near-tangent sphere×cylinder Viviani Booleans, multi-wave DAG mixed-convexity vertex blends, curved-face ruled-bevel chamfers, nested even-odd island extrusions/revolves/lofts, OCCT bi-polar ellipsoid STEP import, and SSI `twoSum` outward error bounds.

## [0.2.0] - 2026-12-11

Milestone 2 SDK release expanding `barocss/cad` to **13 publishable MIT packages** (adding `@barocss/cad-model` and `@barocss/cad-cli`), pure-TypeScript Vector PDF & layered 2D DXF manufacturing drawing exporters, non-blocking Worker RPC, exact IGES 5.3 clamping, far-from-origin invariance, and automated public API surface checks.

### Added

- **13 Publishable MIT Packages (`+ @barocss/cad-model`, `+ @barocss/cad-cli`)** (`#3368`):
  - `@barocss/cad-model` — Publishable `.bcad` parametric document model, assemblies, drawings, engineering checks, and agent tools with full `dist/` ESM + `.d.ts` exports (zero `node:*` runtime imports, 11 domain barrels + wildcard subpaths).
  - `@barocss/cad-cli` — Publishable `barocss-cad` headless CLI (207 commands) and stdio JSON-RPC 2.0 MCP server (`barocss-cad-mcp`) running directly from packed tarballs with zero runtime `esbuild` dependency.
- **Native Pure-TS Vector PDF (`/pdf`) & Layered 2D DXF (`/dxf`) Drawing Export** (`#3360`, `#3365`):
  - `@barocss/cad-projection/pdf`: Zero-native-dependency PDF 1.4 vector sheet writer (`renderPdf`, `renderPdfBytes`) with exact `xref` byte offsets, ISO A4–A0 / ANSI A–D sheet sizes, ISO 5455 scales, ISO 128-30 projection symbols, hidden/centerline dash patterns, dimensions, BOM tables, and toggleable title block metadata (`partNumber`, `material`, `mass`, `author`, `organization`).
  - `@barocss/cad-projection/dxf`: Deterministic ASCII DXF 2000+ (`AC1015`) & R12 (`AC1009`) 2D drawing exporter with canonical CAD layers (`VISIBLE`, `HIDDEN`, `CENTER`, `DIM`, `SECTION_HATCH`, `BORDER`) and exact `CIRCLE`/`ARC`/`ELLIPSE` emission.
- **Non-Blocking `@barocss/cad/worker` RPC & Public API Surface Guard** (`#3361`, `#3367`):
  - Zero-`node:*` `createCadWorkerClient` / `createCadWorkerHandler` over standard `MessagePort` / Web `Worker` interfaces with `AbortSignal` cancellation (`ABORT_ERR`), progress callbacks, and structured `KernelError` serialization.
  - Automated `scripts/check-api-surface.mjs` snapshot check covering all 13 SDKs (143 subpaths) in CI.

### Fixed

- **Exact IGES 5.3 Unclamped B-Spline Clamping & Origin Invariance** (`#3366`, `#2168`):
  - Replaced destructive outer-knot overwrite in `iges-general-import.ts` with exact Boehm knot insertion, interior knot multiplicity pruning (`> degree`), and standalone surface DE label preservation.
  - Added centroid-shift origin invariance to `fitSetbackG1Patch` (`setback-fit.ts`) and `fairSurface` (`class-a-surfacing.ts`), eliminating far-from-origin millimeter drift.
  - Switched `brep-tessellate.ts` `surfaceTriangles` UV seed grid from fixed `25×25` to directional adaptive density.
- **Cross-Platform Release & Quality Hardening** (`#3364`):
  - Replaced all 14 hardcoded macOS evidence paths across `packages/barocss-cad/scripts/` with `os.tmpdir()` / `BAROCSS_EVIDENCE_DIR` and re-enabled Linux `test:consumer` in `release.yml`.
  - Unified all 25 missing refusal codes + 4 IGES codes in `CAD_REFUSAL_CODES`, made `ComputeJobCancelledError` extend `KernelError` (`ABORT_ERR`), and resolved all 42 `@barocss/cad` ESLint errors (0 errors, 0 warnings).

## [0.1.0] - 2026-12-11

First official SemVer release across all **11 publishable MIT SDK packages**, graduating from `0.0.0` development manifests with verified npm tarball packing, consumer smoke tests, empirical kernel benchmarks, and automated GitHub Release + npm OIDC Trusted Publishing workflows.

### Published MIT SDK Packages (`0.1.0`)

- `@barocss/cad` — Pure-TypeScript exact B-Rep & NURBS solid/surface kernel (zero WASM)
- `@barocss/cad-frames` — Structural frames, weldments, standard section tables, gussets & cut lists
- `@barocss/cad-sheet` — Sheet-metal flanges/hems/jogs, K-factor flat-pattern DXF unfolding & nesting
- `@barocss/cad-parts` — Standard mechanical parts (gears, drives, shafts, bearings, springs, cams, ISO 286 fits)
- `@barocss/cad-cae` — FEA, thermal/CFD, 3/5-axis CAM, DFM, mold, tolerance & robotics solvers
- `@barocss/cad-interop` — Three.js / Babylon.js / Pixi3D adapters, GLB/packet codecs, KiCad PCB & STEP healing
- `@barocss/cad-projection` — Deterministic headless 2D HLR vector SVG & CPU PNG technical drawing projection
- `@barocss/physics` — Bounded fixed-step engineering physics checks
- `@barocss/gpu` — WebGPU PBR renderer, MatCap shading, shadows & DFM compute analyses
- `@barocss/viewer` — Framework-agnostic CAD review viewport, selection, inspection & snapshots
- `@barocss/cad-react` — Declarative JSX CAD modeling with `<CadViewport />` & `<CadDrawing />`

### Added

- **CAD Exchange — ASCII DXF R12/2000+ Importer** (`#3224`): Parses `LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE`, `POLYLINE`/`VERTEX`, `SPLINE`, `ELLIPSE`, `INSERT`/`BLOCK` transforms, and layers into clean 2D sketch loops with Studio drag-and-drop & auto-extrude support (`#3330`).
- **CAD Exchange — General IGES 5.3 Importer** (`#3220`): Imports Trimmed Parametric Surfaces (`142`/`144`), Manifold Solid B-Rep Objects (`186`), Transformation Matrices (`124`), and analytic curves/surfaces into exact B-Rep solids and Studio workflows.
- **Fillet, Chamfer & Shell Expansion** (`#3227`):
  - Translational chamfers (`equal`, `d1/d2`, `distance+angle`, convex & concave) on straight `plane × cylinder` and `cylinder × cylinder` edges.
  - General B-Rep shell fallback expanding shelling to partial-turn straight-profile revolves, swept elbows/tubes with profile holes & side openings, curved side walls, and multi-slab filleted solids.
  - Published capability matrix in [`packages/barocss-cad/docs/fillet-shell-capabilities.md`](packages/barocss-cad/docs/fillet-shell-capabilities.md).
- **General Boolean Conformance & RB Fuzz Corpus** (`#3225`):
  - 8 analytical conformance fixtures (`packages/barocss-cad/conformance/rb5-boolean/`) covering coplanar overlap/abutment, tilted coplanar subtraction, oblique Steinmetz cylinders, partial penetration, internal tangency, Viviani sphere-cylinder intersection, and coincident freeform NURBS sub-patch subtraction.
  - 6 committed RB fuzz fixtures (`fuzz-3225-*`) + `degenerateBooleanCaseOf` generator and capability contract in [`packages/barocss-cad/docs/boolean-capabilities.md`](packages/barocss-cad/docs/boolean-capabilities.md).
- **Empirical Kernel Benchmarks & Oracle Report** (`#3228`): Published reproducible benchmarks in [`packages/barocss-cad/BENCHMARKS.md`](packages/barocss-cad/BENCHMARKS.md) — **4/4 core throughput targets PASS**, **94/94 curved-Boolean oracles PASS** (`max rel err 2.65e-8`), and **7/7 STEP roundtrip checks PASS**.
- **Release Infrastructure & SemVer Policy** (`#3229`, `#3332`):
  - Added [`VERSIONING.md`](VERSIONING.md) and [`CHANGELOG.md`](CHANGELOG.md).
  - Hardened `scripts/check-release-pack.mjs` and `scripts/release-notes.mjs` to enforce lockstep non-`0.0.0` SemVer, zero `workspace:*` leaks, zero `node:*` browser-runtime imports, zero `src/` leaks, and release tag parity.
  - Added path-filtered affected CI lanes (`scripts/ci-affected.mjs`) to skip unrelated runners (`#3338`).

### Performance

- **12-Edge Box Fillet (`5.8×` faster)** (`#3227`): Reduced `box-fillet-12-edges` from `935.5 ms` to `272.5 ms` cold (`161.0 ms` warmed, `-82.8%`) via zero-allocation `CurveEval2.into` evaluators, cached canonical orthogonal corner tool templates, O(1) linear edge reach, and conservative AABB half-space culling on `plane × sphere` cuts.

### Fixed

- **Coincident Freeform NURBS Sub-Patch Booleans** (`#3225`): Replaced symmetric sample-only coincidence checks in `analytic-boolean.ts` with asymmetric 2D non-collinear `overlapOn` detection so small coincident NURBS sub-patches lying strictly between a host face's 5×5 sample grid stations cut cleanly with exact volume conservation (`1e-6`).
- **Release Packaging Hygiene** (`#3332`): Removed stale private dependencies, verified all 11 SDK tarballs pack cleanly with valid `dist/` export targets, and aligned `CAD_KERNEL_VERSION` with `@barocss/cad` `0.1.0`.
