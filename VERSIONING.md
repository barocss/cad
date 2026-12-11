# Versioning & Release Policy

All 13 public `@barocss/*` MIT SDK packages follow [Semantic Versioning 2.0.0](https://semver.org/) under a **lockstep `0.MINOR.PATCH`** schedule during the `0.x` series.

## 1. SemVer Rules (`0.x` Series)

| Bump | Format | When to Increment |
| --- | --- | --- |
| **Minor** | `0.MINOR.0` | Breaking public API changes, new domain modules, or major kernel/exchange milestones. |
| **Patch** | `0.MINOR.PATCH` | Backwards-compatible bug fixes, geometric robustness improvements, performance optimizations, and additive non-breaking APIs. |
| **Pre-release** | `0.MINOR.PATCH-rc.N` | Release candidates cut for external consumer verification before promoting a stable tag. |

- **`0.0.0` is prohibited** for publishable SDKs and rejected automatically by `node scripts/release-notes.mjs --check` and `pnpm check:release`.
- **`1.0.0` Graduation Criteria**: Public TypeScript API stability across Tier 1 SDKs (`@barocss/cad`, `@barocss/cad-projection`, `@barocss/cad-interop`), external commercial consumer adoption, and zero P0 geometry/exchange regressions across the conformance & RB fuzz corpus.

## 2. Lockstep Versioning & Changesets Decision

During `0.x`, all **13 publishable MIT SDK packages** share a single lockstep version (starting at **`0.1.0`**) and are released together without Changesets:

1. **Zero peer-mismatch risk**: Downstream consumers installing `@barocss/cad`, `@barocss/cad-projection`, `@barocss/cad-interop`, `@barocss/gpu`, `@barocss/viewer`, or `@barocss/cad-react` always pin matching versions (`0.1.0`) whose internal `PartOperationRegistry` and B-Rep transport types are guaranteed compatible.
2. **Low ceremony for high-velocity kernel work**: Cross-package kernel + projection + interop PRs do not require per-PR changeset files; release notes are synthesized directly from Conventional Commits (`feat:`, `fix:`, `perf:`) and curated in [`CHANGELOG.md`](CHANGELOG.md).
3. **Post-`v0.1.0` independent-repo transition**: Once physical repository splits (`barocss-cad-docs`, `barocss-cad-studio`, etc.) occur after `v0.1.0`, independently versioned repositories may adopt per-repo SemVer or Changesets while keeping the core MIT SDK family synchronized on `0.MINOR`.

## 3. Publishable SDK Inventory (13 MIT Packages)

Packages are published in topological dependency order:

| Order | Package | Tier | License | Role |
| --- | --- | --- | --- | --- |
| 1 | `@barocss/cad` | Tier 1 (Core) | MIT | Pure-TS B-Rep & NURBS kernel, Booleans, Fillets/Shells, STEP/IGES/STL/DXF I/O |
| 2 | `@barocss/cad-frames` | Tier 2 (Domain) | MIT | Structural frames, weldments, section tables, gussets & cut lists |
| 3 | `@barocss/cad-sheet` | Tier 2 (Domain) | MIT | Sheet-metal flanges/hems/jogs, K-factor flat DXF unfolding & nesting |
| 4 | `@barocss/cad-parts` | Tier 2 (Domain) | MIT | Gears, drives, shafts, bearings, springs, cams, hardware & ISO 286 fits |
| 5 | `@barocss/cad-cae` | Tier 2 (Domain) | MIT | FEA, thermal/CFD, 3/5-axis CAM, DFM, mold, tolerance & robotics solvers |
| 6 | `@barocss/cad-interop` | Tier 1 (Core) | MIT | Three.js/Babylon.js/Pixi3D adapters, GLB/packet codecs, KiCad PCB & STEP healing |
| 7 | `@barocss/cad-projection` | Tier 1 (Core) | MIT | Deterministic headless 2D HLR vector SVG, PDF, DXF & CPU PNG technical drawing projection |
| 8 | `@barocss/physics` | Tier 2 (Runtime) | MIT | Bounded fixed-step engineering physics checks |
| 9 | `@barocss/gpu` | Tier 2 (Rendering) | MIT | WebGPU PBR renderer, MatCap shading, shadows & DFM compute passes |
| 10 | `@barocss/viewer` | Tier 2 (Rendering) | MIT | Framework-agnostic CAD viewport, picking, inspection & review snapshots |
| 11 | `@barocss/cad-react` | Tier 2 (UI SDK) | MIT | Declarative JSX CAD modeling plus `<CadViewport />` & `<CadDrawing />` |
| 12 | `@barocss/cad-model` | Tier 2 (Model) | MIT | Editable `.bcad` parametric documents, assemblies, drawings, engineering checks & AI agent tools |
| 13 | `@barocss/cad-cli` | Tier 2 (CLI/MCP) | MIT | Headless `barocss-cad` CLI & structured stdio JSON-RPC 2.0 MCP server (Node.js) |

Studio-internal packages (`@barocss/cad-worker`, `@barocss/studio-ui`) and applications (`apps/*`) live in `barocss/cad-studio` and are never published to npm.

## 4. Release Workflow (`Release Packages & GitHub Releases`)

Releases are automated by [`.github/workflows/release.yml`](.github/workflows/release.yml).

### Step 1 — Prepare a Release PR

1. Bump `"version"` across all 13 publishable SDK manifests (and `CAD_KERNEL_VERSION` in `packages/barocss-cad/src/features/library.ts`, verified by `packages/barocss-cad/test/library.test.mjs`).
2. Add the new version section to [`CHANGELOG.md`](CHANGELOG.md).
3. Run the full local release verification gate before opening the PR:

```sh
node scripts/release-notes.mjs --check --tag v0.1.0
pnpm check:release
pnpm type-check
pnpm build:library
pnpm --filter @barocss/cad test:consumer
pnpm --filter @barocss/cad-projection test:consumer:smoke
pnpm check:release:pack
```

`pnpm check:release:pack` builds a real tarball (`pnpm pack`) for all 13 SDKs and verifies:
- `private` is not `true`, `license` is `MIT`, `publishConfig.access` is `public`
- `version` is non-`0.0.0` SemVer and lockstep-identical across all 13 SDKs
- Zero raw `src/` leaks, zero unresolved `workspace:*` dependency specifiers, zero `node:*` runtime imports outside `@barocss/cad-cli`, strict one-way DAG firewall, and every declared `exports` and `bin` entry exists inside the tarball.

### Step 2 — Cut the GitHub Release (Tag Push)

```sh
git tag -a v0.1.0 -m "Release v0.1.0"
git push origin v0.1.0
```

Pushing a `v*.*.*` tag triggers `.github/workflows/release.yml` to:
1. Verify tag-to-manifest lockstep parity (`node scripts/release-notes.mjs --check --tag "$RELEASE_TAG"`) and `pnpm check:release`.
2. Run `pnpm type-check`, `node scripts/build-library.mjs`, consumer smoke tests (`@barocss/cad` and `@barocss/cad-projection`), `pnpm check:release:pack`, and `cad-studio` Vite build verification.
3. Generate `RELEASE_NOTES.md` and publish the **GitHub Release** (`softprops/action-gh-release@v2`).

Tag pushes do **not** publish to npm automatically (safe dry-run by default).

### Step 3 — Publish to npm via OIDC Trusted Publishing

To publish all 13 MIT packages to npm with cryptographic provenance (`--provenance`, no long-lived `NPM_TOKEN` secret):

1. Open **Actions → Release Packages & GitHub Releases → Run workflow** (or run via `gh workflow run release.yml`).
2. Set:
   - `tag`: `v0.1.0` (must match the lockstep version in `package.json`)
   - `publish_npm`: `true`
3. The workflow validates everything identically to a tag push, publishes all 13 packages in topological order with `pnpm publish --access public --provenance --no-git-checks`, and updates/creates the GitHub Release.

### Rollback & Deprecation

Published npm versions are never unpublished (`npm unpublish` breaks downstream lockfiles). If a regression is discovered after publish:
1. Mark the affected version deprecated via `npm deprecate @barocss/<pkg>@<version> "Upgrade to <patch>"`.
2. Ship a lockstep patch release (`0.MINOR.(PATCH+1)`) immediately.
