# Multi-Agent Repository Federation & Stage B Split Runbook

BaroCSS CAD operates under a **4-Repo Domain Federation** optimized for a solo founder orchestrating multiple parallel coding agents without CI contention, blast-radius cross-pollution, or 11-way package publish deadlocks.

## 1. 4-Repo Domain Topology

| Repository | Scope | License | Release Cadence | Exporter Script | Primary Agent Lane |
| --- | --- | :---: | --- | --- | --- |
| **`barocss/cad`** *(MIT SDK monorepo)* | Strictly the **11 publishable MIT SDKs** (`cad`, `cad-projection`, `cad-interop`, `cad-react`, `viewer`, `gpu`, `cad-frames`, `cad-sheet`, `cad-parts`, `cad-cae`, `physics`) + `examples/starters/` | **MIT** | Lockstep SemVer tags (`v0.1.0`, `v0.2.0`) | [`scripts/export-sdk-repo.mjs`](../../scripts/export-sdk-repo.mjs) | Kernel Agent · SDK/Plugin Agent |
| **`barocss/cad-docs`** *(Stage B #1)* | `apps/library-docs`, `examples/starters/` (3 killer demos), `BENCHMARKS.md`, `VERSIONING.md`, `CHANGELOG.md` | **MIT** | Triggered by SDK release (`repository_dispatch: sdk-released`) or docs PRs | [`scripts/export-docs-repo.mjs`](../../scripts/export-docs-repo.mjs) | Docs / DevRel Agent |
| **`barocss/cad-studio`** *(Stage B #2)* | `apps/cad-studio`, `apps/cad-viewer`, `apps/casual-studio`, `apps/cad-desktop` (Tauri v2), `barocss-studio-ui`, `barocss-cad-model`, `barocss-cad-worker`, `barocss-cad-cli` | App | Daily continuous deploy (`cad.barocss.com`) + `sdk-released` sync | `scripts/export-studio-repo.mjs` | Studio UI / Desktop Agent |
| **`barocss/cad-cloud`** *(Stage B #3)* | Cloudflare Workers / Node 22 Stateless CAD API (`/v1/evaluate`, `/v1/drawing`, `/v1/dxf-to-step`, `/v1/dfm-quote`), Auth, Billing, PDM | **Private** | Independent continuous deploy + `sdk-released` sync | [`scripts/export-cloud-repo.mjs`](../../scripts/export-cloud-repo.mjs) | Cloud / Infra Agent |

### Why 11 MIT SDKs Stay Together During `0.x`
Splitting the 11 MIT SDKs into 11 separate repositories during `0.x` would require 11 sequential npm publishes and PRs for every shared B-Rep or `PartOperationRegistry` type refinement. Keeping all 11 MIT SDKs lockstep-versioned in `barocss/cad` guarantees atomic type evolution while isolating high-churn docs, cloud billing, and Studio UI/desktop workloads.

## 2. Active Stage A + Stage B Architectural Firewalls

1. **Zero Private-Studio Imports in Public SDKs (`scripts/check-release-pack.mjs`)**:
   - `auditSdkManifests()` enforces that none of the 11 MIT SDK `src/` trees import `@barocss/cad-model`, `@barocss/cad-worker`, `@barocss/cad-cli`, or `@barocss/studio-ui`, nor any `node:*` runtime builtin.
   - `@barocss/cad-react` uses self-contained structural host contracts (`src/host-types.ts`) so all 11 MIT SDKs build, type-check, and pass unit tests with zero Studio packages present.
2. **Path-Filtered Affected CI (`scripts/ci-affected.mjs`)**:
   - Kernel PRs skip `docs` (~1.5m saved).
   - Studio UI PRs skip `docs`, `build-library`, and all 4 `cad-projection` shards.
   - Starter/README PRs complete in `<1 minute`.
3. **Release-Scoped Site Deploys (`.github/workflows/deploy-site.yml`)**:
   - Routine `packages/*/src/**` commits no longer trigger a full static site rebuild; deploys trigger only on `apps/**` changes, published GitHub Releases, or manual `workflow_dispatch`.
4. **Dual-Mode Standalone Docs (`apps/library-docs/`)**:
   - `docs/.vitepress/config.mts` automatically resolves `@barocss/cad/api` from the workspace when inside `barocss/cad` and from npm `node_modules` when extracted standalone.
   - `pnpm --filter @barocss/library-docs check:docs:standalone` validates all 144 pages, links, asset budgets, `/llms*.txt`, and `_tools.md` / `_refusals.md` snapshots with zero sibling monorepo paths.
5. **Release-Triggered Cross-Repo Sync (`.github/workflows/release.yml`)**:
   - Setting repository variables `CAD_DOCS_REPO`, `CAD_STUDIO_REPO`, and/or `CAD_CLOUD_REPO` along with secret `REPO_DISPATCH_TOKEN` automatically dispatches `event_type: sdk-released` (`{ tag, version }`) to every configured downstream repo on every SDK release.

## 3. Executing the Physical Splits (Post-`v0.1.0` npm Publish)

Once `@barocss/*@0.1.0` is published on npm (or offline via `--pack-tarballs`):

```sh
# 1. Materialize & verify the 11-MIT-SDK-only workspace (+ optional offline tarballs)
node scripts/export-sdk-repo.mjs --out /tmp/barocss-cad-sdk --pack-tarballs /tmp/sdk-tarballs

# 2. Materialize & verify standalone barocss/cad-docs (MIT)
node scripts/export-docs-repo.mjs --out /tmp/barocss-cad-docs --sdk-version 0.1.0
cd /tmp/barocss-cad-docs && pnpm install && pnpm check:docs && pnpm build

# 3. Materialize & verify standalone barocss/cad-studio (Apps + Desktop + Model/Worker/CLI)
node scripts/export-studio-repo.mjs --out /tmp/barocss-cad-studio --sdk-version 0.1.0

# 4. Materialize & verify standalone barocss/cad-cloud (Private Commercial API)
node scripts/export-cloud-repo.mjs --out /tmp/barocss-cad-cloud --sdk-version 0.1.0
```

Create and push each repository explicitly after maintainer confirmation (`gh repo create barocss/<repo> ...`), then set `CAD_DOCS_REPO`, `CAD_STUDIO_REPO`, `CAD_CLOUD_REPO` (repo variables) and `REPO_DISPATCH_TOKEN` (fine-grained PAT with `contents: write` on downstream repos) in `barocss/cad` Settings → Secrets and variables → Actions.

## 4. Swarm Governance Rules (Solo Founder + Parallel Agents)

- **1 Agent Lane = 1 Directory Scope**: Never assign two concurrent agents to the same package directory, workflow file, or `pnpm-lock.yaml`.
- **Isolated Worktrees Only**: Every agent works in a dedicated `/tmp/wt-<topic>` worktree branched from `origin/main` and merges via squash PR.
- **Contract-First Boundaries**: Cross-package and cross-repo integration must use only public `package.json` `exports`, validated locally by `pnpm check:release:pack` and `test:consumer`.
