# Multi-Agent Repository Federation & Stage B Split Runbook

BaroCSS CAD operates under a **4-Repo Domain Federation** optimized for a solo founder orchestrating multiple parallel coding agents without CI contention, blast-radius cross-pollution, or 11-way package publish deadlocks.

## 1. 4-Repo Domain Topology

| Repository | Scope | License | Release Cadence | Primary Agent Lane |
| --- | --- | :---: | --- | --- |
| **`barocss/cad`** *(MIT SDK monorepo)* | All **11 publishable MIT SDKs** (`cad`, `cad-projection`, `cad-interop`, `cad-react`, `viewer`, `gpu`, `cad-frames`, `cad-sheet`, `cad-parts`, `cad-cae`, `physics`) | **MIT** | Lockstep SemVer tags (`v0.1.0`, `v0.2.0`) | Kernel Agent · SDK/Plugin Agent |
| **`barocss/cad-docs`** *(Stage B #1)* | `apps/library-docs`, `examples/starters/` (3 killer demos), `BENCHMARKS.md`, `VERSIONING.md`, `CHANGELOG.md` | **MIT** | Triggered by SDK release (`repository_dispatch: sdk-released`) or docs PRs | Docs / DevRel Agent |
| **`barocss/cad-cloud`** *(Stage B #2, new)* | Cloudflare Workers CAD API, Supabase schema/auth, Stripe billing, PDM storage, AI Copilot gateway | **Private** | Independent continuous deploy | Cloud / Infra Agent |
| **`barocss/cad-studio`** *(Stage B #3, post-`v0.2.0`)* | `apps/cad-studio`, `apps/cad-viewer`, `apps/casual-studio`, `barocss-studio-ui`, `barocss-cad-model`, `barocss-cad-worker` | App | Daily continuous deploy (`cad.barocss.com`) | Studio UI / UX Agent |

### Why 11 MIT SDKs Stay Together During `0.x`
Splitting the 11 MIT SDKs into 11 separate repositories during `0.x` would require 11 sequential npm publishes and PRs for every shared B-Rep or `PartOperationRegistry` type refinement. Keeping all 11 MIT SDKs lockstep-versioned in `barocss/cad` guarantees atomic type evolution while isolating high-churn docs, cloud billing, and Studio UI workloads.

## 2. Stage A + Stage B Guardrails Already Active

1. **Path-Filtered Affected CI (`scripts/ci-affected.mjs`)**:
   - Kernel PRs skip `docs` (~1.5m saved).
   - Studio UI PRs skip `docs`, `build-library`, and all 4 `cad-projection` shards.
   - Starter/README PRs complete in `<1 minute`.
2. **Release-Scoped Site Deploys (`.github/workflows/deploy-site.yml`)**:
   - Routine `packages/*/src/**` commits no longer trigger a full static site rebuild; deploys trigger only on `apps/**` changes, published GitHub Releases, or manual `workflow_dispatch`.
3. **Dual-Mode Standalone Docs (`apps/library-docs/`)**:
   - `docs/.vitepress/config.mts` automatically resolves `@barocss/cad/api` from the workspace when inside `barocss/cad` and from npm `node_modules` when extracted standalone.
   - `pnpm --filter @barocss/library-docs check:docs:standalone` validates all pages, links, asset budgets, `/llms*.txt`, and `_tools.md` / `_refusals.md` snapshots with zero sibling monorepo paths.
4. **Release-Triggered `repository_dispatch` (`.github/workflows/release.yml`)**:
   - Setting repository variable `CAD_DOCS_REPO=barocss/cad-docs` and secret `REPO_DISPATCH_TOKEN` automatically dispatches `event_type: sdk-released` to `barocss/cad-docs` on every SDK release.

## 3. Executing the `barocss/cad-docs` Physical Split (Post-`v0.1.0` npm Publish)

Once `@barocss/*@0.1.0` is published on npm:

```sh
# 1. Materialize a self-contained, npm-consuming barocss/cad-docs repo
node scripts/export-docs-repo.mjs --out /tmp/barocss-cad-docs --sdk-version 0.1.0

# 2. Verify standalone docs checks & VitePress build against real npm packages
cd /tmp/barocss-cad-docs
pnpm install
pnpm check:docs
pnpm build

# 3. Create & push the standalone repository (explicit maintainer action)
gh repo create barocss/cad-docs --public --source . --push
```

Then configure `CAD_DOCS_REPO=barocss/cad-docs` (repo variable) and `REPO_DISPATCH_TOKEN` (fine-grained PAT with `contents: write` on `barocss/cad-docs`) in `barocss/cad` Settings → Secrets and variables → Actions.

## 4. Swarm Governance Rules (Solo Founder + Parallel Agents)

- **1 Agent Lane = 1 Directory Scope**: Never assign two concurrent agents to the same package directory or `pnpm-lock.yaml`.
- **Isolated Worktrees Only**: Every agent works in a dedicated `/tmp/wt-<topic>` worktree branched from `origin/main` and merges via squash PR.
- **Contract-First Boundaries**: Cross-package and cross-repo integration must use only public `package.json` `exports`, validated locally by `pnpm check:release:pack` and `test:consumer`.
