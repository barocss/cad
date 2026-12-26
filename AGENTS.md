---
description: BaroCSS CAD & CAD Studio non-negotiable engineering completeness, analytic geometry, single-source-of-truth, UI/production safety, and adversarial kernel rigor rules.
---

# BaroCSS CAD Engineering Completeness & Quality Rules

## 1. Zero Half-Wired Features & Zero Dead Controls
- Never ship a button, menu item, toggle, or mode that only switches tool state or does nothing.
- Every user-facing control must complete the full 4-step loop before merge:
  `Trigger → Real Geometry/State Mutation → Clear Visual Feedback (active state / readout / toast) → ⌘Z Undo & ⌘⇧Z Redo`.
- Before claiming any sketch or 3D modeling feature is done, verify across ALL applicable shape types (`Rectangle`, `Circle`, `Slot`, `Closed Polygon`, `2-Vertex Curved Loop`, `Open Line`, `3-Pt/Center Arc` including `> 180°` major arcs, `Cubic Bézier`) AND across the full multi-step lifecycle (`Create → Edit #1 → Finish → Re-select via Viewport Face/Body & History Tree → Edit #2 → Shape Swap → Finish`) — never stop at a single-rectangle happy path.

## 2. Analytic Geometry First (No Destructive Polyline Approximation)
- Never approximate circular arcs or cubic Béziers with straight-line polylines when exact analytic math exists (`arcOf`, exact concentric arc offset `R ± t/2`, exact Line–Arc/Arc–Arc tangent circle fillet, `Math.tan(remainingSweep / 4)`, De Casteljau split, convex-hull-clamped Bézier handles).
- Always treat 2-vertex closed curved polygons (`points.length === 2 && hasBulge`, e.g. half-moons from Slice or split circles) as valid closed shapes — never drop them with `points.length >= 3`.
- Keep pure, framework-free 2D/3D computational geometry in `@barocss/cad-model` and `@barocss/cad` as the single mathematical source of truth.

## 3. Single Source of Truth for Shape Order, IDs, Metadata & History
- Always obtain canonical sketch shape order via `getSketchShapes(sketch)` (respecting `activeOutlineIndex`). Never hand-roll `[...sketch.done, sketch.shape]`.
- Reconcile region IDs cleanly across raw sketch state and `withIds(joined)` finish state (ID match with centroid+area fallback) so Paint Bucket (`selectedRegionIds`) never fails on Finish/Extrude.
- Preserve feature linkage metadata (e.g. `sweep-curve` `made` metadata linking `pathSketch` & `sectionSketch`) across `dropStaleMade` and parametric rebuilds so repeated edits never break re-entry.
- Never allow pure selection clicks, tool switches, or entering/exiting Path Edit Mode to clear or invalidate the 2D Sketch Undo stack (`draftHistory`). Clear transient queued history refs on React commit.

## 4. Ergonomic Pointer, Keyboard & IME Invariants
- All click+drag canvas targets (vertices, tangent handles, edges) MUST enforce a `3–4px` CSS pixel deadzone (`moved: false` until crossed) and delta-based motion (`startPos + (pt - startWorld)`), guaranteeing `0.00 mm` drift on clicks/double-clicks.
- Match keyboard shortcuts with `event.code` alongside `event.key` (e.g. `KeyZ`/`KeyY`) so Korean/non-Latin IMEs work identically to English.
- Normalize `WheelEvent.deltaMode` (pixel/line/page), provide responsive pinch & wheel zoom multipliers, and attach a native `{ passive: false }` wheel guard on viewports for pinch-zoom.

## 5. Design System, Tokens, Typography, i18n & Brand Hygiene
- **Dark Mode Token Safety**: In `@barocss/studio-ui` / Tailwind v4, `--color-accent` is the dark hover surface (`#2a303d`), NOT brand blue. Never use `stroke-accent`, `fill-accent`, `text-accent`, or `border-accent` for visible strokes/icons/badges; use `primary` or `--studio-accent-text` (`#7db4ff`).
- **Typography & Icons**: Minimum `12–13px` for interactive UI labels/menus/hints (`16px` crisp foreground modal titles); always set explicit `size-5` (`20px`) or `size-[18px]` on SVGs inside shadcn `<Button>`.
- **Shortcuts**: Render all shortcuts through shared `<ShortcutKeys>` (`font-sans`, OS-aware canonical modifier order: macOS `⌃ ⌥ ⇧ ⌘ Key`, Win/Linux `Ctrl Alt Shift Key`) — never duplicate shortcuts inside menu labels.
- **Segmented Toggles**: Option pairs (e.g. Round/Flat cap) must show unmistakable active visual contrast (`border-primary` + tinted highlight), never indistinguishable `secondary` vs `outline` buttons.
- **100% JSON i18n**: Put all EN/KO strings in `apps/cad-studio/src/i18n/locales/{en,ko}.json` with key parity test; zero inline `locale === 'ko'` maps.
- **Zero Third-Party Trademarks**: External commercial CAD or design product trademarks must return `0` matches across filenames, symbols, CSS, `data-*` attributes, skills, and UI copy.

## 6. Production Service Worker & Lazy Chunk Safety
- Service workers MUST enforce strict MIME guards before caching/serving static assets (never cache `text/html` SPA fallbacks under `.js`/`.css`/`.wasm` URLs) and fetch navigation HTML with `{ cache: 'no-store' }`.
- `vite:preloadError` handlers MUST only call `event.preventDefault()` when a reload is actually triggered; otherwise let the error propagate rather than resolving `React.lazy` to `undefined`.

## 7. Adversarial Kernel Rigor, Anti-Pattern Guard & Author ≠ Critic Review
- **5-Pillar Kernel Rigor Skill**: Before writing or modifying any geometry, NURBS, B-Rep topology, boolean, blend, shell, surface, or mesh code in `@barocss/cad` or `@barocss/plugin-*`, read and follow `.agents/skills/cad-kernel-rigor/SKILL.md` across all 5 pillars (1. Multi-shell/hole/seam topology, 2. Non-convex/non-star/CW/slender/tilted geometry, 3. 27-neighbor spatial welding & non-finite input guards, 4. Zero dead or untested fallback branches, 5. Closed-form quantitative & signed normal assertions).
- **Shared Adversarial Fixtures**: Exercise new and modified kernel features against `packages/barocss-cad/test/helpers/adversarial-fixtures.mjs` (`makeLShapePolygon2D`, `makeUShapePolygon2D`, `makeSlenderRect2D`, `makeCwPolygon2D`, `makeHollowTubeSheet`, `makeThroughHolePlate`, `makeTwoDisjointOpenCups`, `makeHalfCellShift`, `makeNonFiniteValues`).
- **Static Anti-Pattern CI Gate (`pnpm check:antipatterns`)**: Never use single-cell 3D `Math.round` / `Math.floor` coordinate string keys for vertex welding or deduplication (which split vertices straddling `(k + 0.5) * tol` by `1e-9 mm`). Always use `SpatialVertexIndex27`, `weldPoints27`, or `weldPositions27` from `packages/barocss-cad/src/core/spatial-vertex-welder.ts`, and keep `pnpm check:antipatterns` at `0` violations.
- **Mandatory Pre-Merge `Author ≠ Critic` Review**: Every core `barocss/cad` PR must undergo pre-merge adversarial peer review by an engineer/agent other than its author, testing `>= 3` concrete adversarial counterexamples before squash-merging.

## 8. Release Safety, GitHub-Only QA Triage & Microkernel Boundary
- **Local Execution Before PR**: Always execute every newly added or modified test file locally (`node --test` / `pnpm test`) alongside `eslint`, `type-check`, and `pnpm check:antipatterns` BEFORE pushing a PR — never push untested files straight to CI.
- **No Issue-Numbered One-Off Test Explosion**: Do NOT create new issue-numbered one-off test files (`*-<issue>.test.{ts,mjs}`) for bug fixes or incremental features. Append regression and feature test cases directly to the existing domain/subsystem test file instead (create a new domain test file ONLY when introducing a brand-new subsystem).
- **Strict `publish_npm=false` Releases**: Trigger `barocss/cad` releases with `publish_npm=false` (GitHub Release `13/13` `.tgz` tarballs ONLY). Never publish to npmjs.org unless the user explicitly authorizes it.
- **GitHub Issues Only**: Conduct all QA intake, triage, and verification reporting strictly via GitHub Issues/PRs — never poll or write local `.relay/` or `GEMINI_QA_INBOX.md` files.
- **3-Tier Priority & Hidden-P1 Audit**: Prioritize **1. Core Kernel & Core SDK (`@barocss/cad*`) → 2. CAD Studio (`barocss/cad-studio`) → 3. External Plugins (`@barocss/plugin-*`)**. Always verify unlabeled and `[P2]` core issues against `origin/main` source code to catch hidden P0/P1 geometry/crash/security bugs before deferring to backlog.
- **Someday Exclusion & Roadmap Stage**: Issues labeled `someday` are intentionally deferred and excluded from the active backlog. Loop lanes and agents must not select, implement, or close `someday` issues; every issue-selection query must exclude them (`-label:someday`). Only the maintainer removes the label to reactivate an issue. Active-backlog issues carry a roadmap stage (M1 solo-usable → M2 others-usable → M3 chargeable → M4 team-usable; current sellable workflow is agent CAD); an issue with no stage, or staged beyond the current milestone, is a `someday` candidate, not loop work. Review the `someday` set monthly; an issue deferred through two reviews is closed with a rationale comment or split into a smaller active issue.
- **Microkernel & SPI v3 Plugin Isolation**: Keep `@barocss/cad` lean (`pnpm check:microkernel` === `0`, `runtime-sccs=0`, strictly one-way `plugin -> @barocss/cad` dependency). Never move extracted `@barocss/plugin-*` domain code back into the core kernel.
- **Comprehensive `@barocss/plugin-*` `README.md` Standard**: Every new or extracted `@barocss/plugin-*` package MUST ship with a production-grade `README.md` (`150+` lines, 100% code-verified against `package.json` & `src/index.ts`) containing all 7 mandatory sections before merge: **1. Overview & Architecture (with Mermaid diagram)**, **2. Installation & Subpath Exports**, **3. Quick Start (runnable TypeScript examples)**, **4. Complete Public API & Domain Bounds Reference**, **5. Error Handling, Refusal Codes & Safety Limits**, **6. SPI v3 & Studio Integration**, and **7. Geometry Invariants & Verification Commands**.

## 9. Done Means User Flow Completed, Not Module Exists
- **Completion criterion**: A feature is done only when a user can complete the whole flow in Studio — entry point visible, steps connected, result visible and undoable. A kernel/SDK module existing, exporting, or passing unit tests is NOT done by itself.
- **No unconnected exports**: Do not add a new public export/module without a consumer. Every new module must land with its Studio entry point and flow connection in the same change, or state the explicit exception (e.g. CLI/MCP-only surface, staged rollout with a tracking issue) in the PR body.
- **Flow-unit QA**: QA must include end-to-end flow cases (e.g. insert part → place → mate → joint motion → interference/BOM; new document → sketch → solid → assembly → drawing → export), not only feature-unit checks. A flow that breaks mid-way is a FAIL even if each unit passes alone.
- **Visual judgment**: Numeric results (interference volume, DOF, BOM rows) never substitute for looking at the screen. FAIL states and sample initial states need a screenshot and a visual note (parts overlapping, edges crossing faces, broken shapes). A numeric PASS with a visibly wrong screen is a FAIL/observation.
- **Registration**: New FAILs found in QA are reported as registration candidates and filed in a user-present batch; they must not accumulate silently in local files.
- **Grammar Update Live Browser Showcase**: Every `.barocad` grammar update (`@barocss/barocad` version bump) MUST be rolled out to `barocss/cad-studio` and demonstrated live in the built-in `/browser` webview on new models exercising the added constructs (both sample showcase and live AI chat modeling) with host-verified screenshots.

## 10. Baseline-First Regression Prevention, Fresh-Build Verification, Cross-Package & AnTT Lockstep Gates
- **Golden Baseline Invariant (Never Break Core Sketch/Modeling Flows)**: Any bug fix or feature change MUST preserve 100% of core 2D sketch (line, rect, circle, arc, offset, trim, GCS DOF, undo) and core 3D modeling (extrude, cut, fillet, shell, hole, boolean, split, re-edit) baseline contracts.
- **Narrow Guard / Opt-In Isolation on Shared Paths**: When fixing an edge case in shared paths (`extractPlanarRegions`, `boolean-regions`, `boolean-stitch`, `general-shell`, `editCommand`, `draftHistory`, etc.), isolate the change with a narrow predicate or explicit opt-in branch so existing normal inputs remain numerically/topologically invariant.
- **Fresh-Build-Only Attribution & Zero Red-CI Merges**: Never dismiss a failing test as "pre-existing on `main`" without running a **fresh build** (`pnpm build` / `node scripts/build-library.mjs`) on both `main` and the PR branch. Never merge a PR while CI (`build`, `type-check`, `test`, `check:bundle-size`) is red; fix or isolate root causes first.
- **Strict Test-Expectation Preservation**: Treat any failing existing test as a code regression first. Updating an existing test's assertion or tolerance is allowed ONLY when a closed-form mathematical/physical proof shows the previous expectation was wrong AND both the PR description and independent `Author ≠ Critic` review explicitly approve the contract change.
- **Cross-Package, Bundle-Budget & AnTT Lockstep Gates**: Before opening or updating any core `barocss/cad` PR, run locally:
  1. Fresh build of modified + downstream packages (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-cli`, etc.)
  2. Modified + baseline golden tests across affected and downstream packages
  3. `pnpm check:antipatterns` (`0`), `pnpm check:microkernel` (`0`), `type-check` (`0`), and `pnpm check:bundle-size -- --check` (never exceed `@barocss/cad/api#part` or other entry budgets; deduplicate shared math into Layer-0 SSOT rather than casually bumping caps)
  4. Whenever B-Rep topology, Euler operators, boolean/stitch parity, shell/fillet/replace-face, planar region split, NURBS/Bernstein culling, or SubD invariants change, co-evolve `packages/barocss-cad/specs/antt/src/*.antt` and `scripts/check-antt-invariants.mjs` and pass `pnpm check:antt-invariants` + `node --test scripts/check-antt-invariants.test.mjs` with zero proof escape tokens.
- **Independent Critic Baseline Audit**: Every pre-merge `Author ≠ Critic` review MUST verify BOTH `>= 3` adversarial counterexamples for the new fix AND core baseline regression checks (basic box/cylinder/sketch/extrude/cut/fillet/shell/undo/re-edit) on a freshly built `dist`.

## 11. Self-Improving Engineering Loop, Matrix Spec Gates & `tsgo` Acceleration
- **Permanent `Shape × Operation` Matrix Gate**: Any change touching 2D sketch geometry, constraints, transforms, or operations (`packages/barocss-cad-model/src/sketch/*`, `outlineGeometry`, `corner`, `offset`, `trim`, `select`, `band`, `loops`, etc.) MUST pass the permanent `7 × 9` (`63/63`) `Shape × Operation` matrix gate (`node --test packages/barocss-cad-model/test/sketch-operation-matrix.test.ts`), covering `Rectangle`, `Circle`, `Slot`, `Closed Polygon`, `2-Vertex Curved Loop`, `Open Polyline`, and `Cubic Bézier` across every sketch operation. When a new sketch shape or operation is added, extend the matrix in the same PR.
- **`tsgo` Default with `--tsc` Release Fallback**: Routine local and CI type-checking (`node scripts/type-check.mjs`) and library builds (`node scripts/build-library.mjs`, `node scripts/build-workspace-tsc.mjs`) default to `@typescript/native-preview` (`tsgo`) for 5–6× faster feedback. Keep TypeScript 7 compatibility (no deprecated `baseUrl` in `tsconfig.json`) and run `node scripts/type-check.mjs --clean --tsc` before cutting every release tag as the canonical `tsc` parity check.
- **Post-Release Retrospective Materialization**: After every release (`vX.Y.Z`) or major QA wave, perform a root-cause retrospective and materialize recurring failure classes into permanent, mechanical CI/test/lint/AnTT/matrix gates (never leave lessons as prose-only notes) and codify the invariant in `AGENTS.md`.
- **Refusal-Code Registry Lockstep**: Every new bracketed refusal code (`[CODE]`) emitted anywhere in `@barocss/cad*` or `@barocss/plugin-*` MUST be registered in `CAD_REFUSAL_CODES` and `CAD_ERROR_CODES` in `packages/barocss-cad/src/core/error-codes.ts` and pass `packages/barocss-cad/test/error-codes.test.mjs`.
