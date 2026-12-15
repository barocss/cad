---
name: barocss-release-and-qa-loop
description: >-
  End-to-end GitHub-only QA triage, 4-lane kernel/SDK swarm orchestration with
  Author!=Critic pre-merge peer review, publish_npm=false GitHub Release tarball
  publishing, and barocss/cad-studio Desktop (1440x900/1024x768) live rollout QA.
---

# BaroCSS Autonomous Release & GitHub-Only QA Loop

## 1. GitHub-Only Intake & 3-Tier Triage
1. Poll open issues strictly via `gh issue list --repo barocss/cad` and `barocss/cad-studio` (never local relay/inbox files).
2. Audit every new or unlabeled/`[P2]` core issue directly against `origin/main` source code to promote hidden P0/P1 geometry, crash, or security bugs.
3. Dispatch in strict priority order:
   - **Tier 1**: Core Kernel (`@barocss/cad`) & Core SDK (`cad-model`, `cad-projection`, `viewer`, `cad-react`, `cad-interop`, `cad-parts`, `cad-cli`, `cad-cae`).
   - **Tier 2**: `barocss/cad-studio` Desktop issues & SDK version rollouts.
   - **Tier 3**: External `@barocss/plugin-*` packages (only when Tier 1 & 2 queues are clear).

## 2. Isolated Worktree, Local-First Execution & Author != Critic Review
1. Assign strictly non-overlapping file/package lanes in isolated `/tmp/wt-*` worktrees branched from `origin/main`.
2. Run all new/modified tests locally FIRST + full gates before pushing:
   - `eslint` (`0`), `pnpm build:library` (`19/19`), `pnpm type-check` (`19/19`), `pnpm check:antipatterns` (`0`), `pnpm check:oracle` (`53/53`), `pnpm check:kernel-invariants` (`79/79`), `pnpm check:api` (`19/19` exports & `.d.ts` valid), `pnpm check:deps` (`runtime-sccs=0`), `pnpm check:microkernel` (`0`), `pnpm check:commands` (`19/19`).
3. Wait for all GitHub Actions CI checks GREEN, then obtain `[review-ok]` from a different peer worker who actively tests `>= 3` concrete adversarial counterexamples BEFORE squash-merging.
4. Delete temporary `/tmp/wt-*` worktrees and sync `/tmp/wt-qa-main` after merge.

## 3. `barocss/cad` Release (`publish_npm=false` STRICT)
1. Bump workspace versions (`0.5.X` → `0.5.X+1`), verify all local + CI gates, and squash-merge the bump PR to `main`.
2. Trigger `.github/workflows/release.yml` on `main` with `publish_npm=false`.
3. Verify `gh release view v0.5.X+1 --repo barocss/cad` reports `13/13` `.tgz` tarball assets downloadable (`HTTP 200`) and npm publish step skipped.

## 4. `barocss/cad-studio` Rollout & Desktop Live QA
1. Update all `13/13` `@barocss/*` tarball URLs + `pnpm-lock.yaml`, verify `pnpm check:sdk`, `pnpm type-check`, `pnpm check:ui`, `pnpm build:site && pnpm check:bundle` (`< 5,000 KB gz`), EN/KO i18n parity, and `0` third-party trademarks.
2. Squash-merge on CI GREEN and wait for the production deploy to `https://cad.barocss.com/` (`HTTP/2 200`).
3. Run live browser verification strictly at **Desktop `1440×900` (and `1024×768` for layout/dock checks; NEVER mobile `390×844`)**:
   - Verify `0` console/page/CSP/404 errors, light/dark contrast, EN/KO UI copy, and real kernel modeling flows (2D Sketch → Extrude/Fillet/Boolean/Direct Edit → Undo/Redo).
   - Always inspect the host-verified screenshot via `read_file` before closing issues or reporting done.
