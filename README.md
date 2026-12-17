# BaroCSS CAD

**Pure-TypeScript B-Rep & NURBS CAD SDK (`0 WASM`, `MIT`)** — run exact solid modeling, Booleans, fillets/shells, STEP/IGES/DXF exchange, and 2D hidden-line technical drawings in browsers, Node.js, and Edge Workers with **`<50 ms` cold start**.

```sh
npm install @barocss/cad@0.1.0
```

## Why BaroCSS CAD?

| Capability | `opencascade.js` (WASM) | Mesh-only (Three.js / Manifold) | **BaroCSS CAD (`@barocss/cad` 0.1.0)** |
| --- | --- | --- | --- |
| **Runtime & Bundle** | 15–25 MB WASM, 1.5–3s cold start, manual `.delete()` | Lightweight JS/WASM, triangles only | **3.46 MB** pure ESM (`0 WASM`), **`<50 ms` cold start**, standard JS GC |
| **Exact B-Rep / NURBS** | Yes (C++ OCCT) | No (faceted approximation) | **Yes** — exact analytic + NURBS B-Rep, strict manifold topology checks |
| **CAD Exchange** | STEP / IGES | STL / GLB only | **STEP AP214/242, General IGES 5.3, ASCII DXF R12/2000+, STL, GLB** |
| **2D Technical Drawings** | External / custom | No exact hidden-line projection | **Built-in headless HLR SVG & CPU PNG** (`@barocss/cad-projection`) |
| **License** | LGPL-2.1 | MIT / Apache | **MIT** across all 13 publishable SDK packages |

## Empirical Kernel Benchmarks (`BENCHMARKS.md`)

All metrics are reproducible from a single command (`node packages/barocss-cad/scripts/benchmark-report.mjs`) and documented in [`packages/barocss-cad/BENCHMARKS.md`](packages/barocss-cad/BENCHMARKS.md):

| Benchmark / Gate | Measured (`v0.1.0`) | Target | Status |
| --- | --- | --- | :---: |
| **100-face prismatic Boolean** | **27.8 ms** | `≤ 50 ms` | PASS |
| **2,000-hole mounting plate** | **489.1 ms** | `≤ 2,000 ms` | PASS |
| **Boolean scaling slope** | **1.14** | `≤ 1.30` | PASS |
| **12-edge box fillet** | **272.5 ms cold / 161.0 ms warmed** | `≤ 300 ms` | PASS |
| **Curved-Boolean analytical oracles** | **94 / 94 PASS** (max rel err `2.65e-8`) | 100% | PASS |
| **STEP AP214/242 roundtrip checks** | **7 / 7 PASS** | 100% | PASS |

Capability contracts: [`fillet-shell-capabilities.md`](packages/barocss-cad/docs/fillet-shell-capabilities.md) · [`boolean-capabilities.md`](packages/barocss-cad/docs/boolean-capabilities.md) · [`VERSIONING.md`](VERSIONING.md) · [`CHANGELOG.md`](CHANGELOG.md)

## 5-Minute Quickstart

```ts
import { param, part } from '@barocss/cad/api';

const flange = part('MountingFlange')
  .parameter('width', 90)
  .parameter('depth', 64)
  .parameter('thickness', 10)
  .box({ w: param('width'), d: param('depth'), h: param('thickness') })
  .fillet(b => b.edges().along('z'), { radius: 6 })
  .hole(b => b.faces().facing('+z'), { x: 45, y: 32, d: 24 });

console.log(flange.mass({ density: 2.7 }).mass); // grams (Al 6061)
const stepText = flange.step('MountingFlange');  // ISO 10303 STEP AP214/242
```

## Agent Skills & Plugin Marketplace (`Claude Code`, `Codex`, `GitHub Copilot`)

BaroCSS CAD ships **1 core engineering skill** (`barocss-cad` + 10 modular domain guides) and **5 outcome-oriented workflow skills** with a 1:1 regression evaluation harness ([`evals/`](evals/README.md)):

### 1. Install in < 5 Minutes (3 Supported Paths)

- **Path A — Agent Plugin Marketplace** (`plugin.json` / `.claude-plugin/` / `.codex-plugin/` / `.github/plugin/`):
  ```sh
  # Claude Code marketplace
  /plugin marketplace add barocss/cad
  /plugin install barocss-cad@barocss-cad-marketplace

  # GitHub Copilot CLI / VS Code plugin
  copilot plugin install barocss/cad
  ```
- **Path B — `npx skills` CLI (Claude Code, Codex, Copilot, Cursor)**:
  ```sh
  npx skills add barocss/cad
  # Update installed skills to latest:
  npx skills update
  ```
- **Path C — CLI Bootstrapper or Manual Copy**:
  ```sh
  # Automatically installs skills + stdio MCP config (--workflows includes all 5 workflow skills):
  npx -y @barocss/cad-cli init --client claude,codex,copilot --workflows

  # Or copy directly into your agent skills directory:
  cp -R skills/barocss-* ~/.claude/skills/      # Claude Code
  cp -R skills/barocss-* ~/.agents/skills/      # OpenAI Codex
  cp -R skills/barocss-* .github/skills/        # GitHub Copilot
  ```

### 2. Shipped & Planned Skill Catalog

| Skill | Layer | Status | Outcome / Deliverables |
| --- | :---: | :---: | --- |
| [`barocss-cad`](skills/barocss-cad/SKILL.md) | Core + 10 Domains | **Shipped** | Parametric B-rep modeling, sketching, assemblies, sheet metal, drawings, FEA/DFM, `check` gate & Live Studio bridge |
| [`barocss-enclosure-to-3d-print`](skills/barocss-enclosure-to-3d-print/SKILL.md) | Workflow | **Shipped** | Parametric enclosure → `analyze_dfm` additive gate → `check` → watertight `.stl` |
| [`barocss-bracket-to-drawing-pdf`](skills/barocss-bracket-to-drawing-pdf/SKILL.md) | Workflow | **Shipped** | Load-bearing bracket → `analyze_fea` safety factor → A4 HLR `.pdf` & `.step` |
| [`barocss-assembly-clearance-bom`](skills/barocss-assembly-clearance-bom/SKILL.md) | Workflow | **Shipped** | Multi-part linked occurrences → zero-interference `check` → snapshot BOM & `.step` |
| [`barocss-sheet-metal-to-dxf`](skills/barocss-sheet-metal-to-dxf/SKILL.md) | Workflow | **Shipped** | Bent sheet-metal bracket/tray → unfold & manifold `check` → shop `.dxf` & `.step` |
| [`barocss-step-import-edit-export`](skills/barocss-step-import-edit-export/SKILL.md) | Workflow | **Shipped** | External STEP import → feature/direct edit → `compare_bodies` delta & revised `.step` |
| `barocss-cnc-cam-release` | Workflow | *Planned (`#3743`)* | Feature recognition → 2.5D toolpath → Z-map/machine verification → gated G-code |
| `barocss-robot-urdf-mjcf` | Workflow | *Planned (`#3718`)* | Kinematic joint chain → actuator sizing → Sim2Real URDF / MuJoCo MJCF bundle |
| `barocss-drawing-import-rebuild` | Workflow | *Planned (`#3713`)* | 2D drawing digest cache → `reviewRequired` dimension audit → 3D B-rep rebuild |

## 3 Killer Reference Starters ([`examples/starters/`](examples/starters/))

| Starter | Scenario | SDKs Used | Highlights |
| --- | --- | --- | --- |
| [**1. React 3D Product Configurator**](examples/starters/react-product-configurator/) | Web product customizer | `@barocss/cad`, `@barocss/cad-projection`, `@barocss/cad-react` | `<130` lines TSX, live WebGPU 3D + 4-view HLR SVG + 1-click STEP AP242 download |
| [**2. DXF-to-3D CNC Sheet/Plate Quoter**](examples/starters/dxf-cnc-quoter/) | Online CNC/laser quoting portal | `@barocss/cad`, `@barocss/cad-projection` | ASCII DXF R12/2000+ upload → B-Rep 3D extrusion → DFM checks + cost quote + STEP + 4-view SVG |
| [**3. AI Code-to-STEP Agent Loop**](examples/starters/ai-code-to-step-loop/) | Autonomous AI CAD copilot | `@barocss/cad`, `@barocss/cad-projection`, `@barocss/cad-react/dsl` | Headless JSX CAD → `checkBrep({ strict: true })` + wall/mass oracle → self-repair → STEP + 4-view SVG |

Run all 3 starters end-to-end from the repo root:

```sh
node examples/starters/verify-starters.mjs
```

## Publishable MIT SDK Packages (`v0.1.0`)

All **13 publishable MIT SDKs** share lockstep SemVer (`0.1.0`), zero private dependencies, browser-safe universal builds (with Node.js builtins confined to `@barocss/cad-cli`), and verified npm tarball exports (`pnpm check:release:pack`):

```text
@barocss/cad (Core B-Rep / NURBS / Boolean / Fillet / Shell / STEP·IGES·DXF kernel + PartOperationRegistry)
 ├── @barocss/cad-projection   Deterministic headless 2D HLR vector SVG, PDF, DXF & CPU PNG technical drawings (Tier 1)
 ├── @barocss/cad-interop      Three.js / Babylon.js / Pixi3D adapters, GLB codecs, KiCad PCB & STEP healing (Tier 1)
 ├── @barocss/gpu + viewer     WebGPU PBR renderer, MatCap shading, picking & DFM compute passes (Tier 2)
 ├── @barocss/cad-react        Headless JSX CAD compiler (/dsl) + embeddable <CadEmbed /> & <CadDrawing /> (/sdk) (Tier 2)
 ├── @barocss/cad-frames       Structural frames, weldments, section tables, gussets & cut lists (Tier 2)
 ├── @barocss/cad-sheet        Sheet metal (flanges, hems, jogs, forming), K-factor flat DXF & nesting (Tier 2)
 ├── @barocss/cad-parts        Gears, drives, shafts, bearings, springs, cams, O-rings & ISO 286 fits (Tier 2)
 ├── @barocss/cad-cae          FEA, thermal/CFD, 3/5-axis CAM, DFM, mold, tolerance & robotics solvers (Tier 2)
 ├── @barocss/physics          Bounded fixed-step engineering physics checks (Tier 2)
 ├── @barocss/cad-model        Editable `.bcad` documents, assemblies, drawings, engineering checks & agent tools (Tier 2)
 └── @barocss/cad-cli          Headless `barocss-cad` CLI & structured stdio JSON-RPC 2.0 MCP server (Tier 2, Node.js)
```

| Package | Tier | License | Use it to |
| --- | :---: | :---: | --- |
| [`@barocss/cad`](packages/barocss-cad) | Tier 1 | MIT | Build and inspect exact B-Rep & NURBS solids, surfaces, mass properties, and STEP/IGES/STL/DXF files. |
| [`@barocss/cad-projection`](packages/barocss-cad-projection) | Tier 1 | MIT | Project solids, curves, trimmed surfaces, and meshes into deterministic 2D HLR SVG, vector PDF, DXF & CPU PNGs. |
| [`@barocss/cad-interop`](packages/barocss-cad-interop) | Tier 1 | MIT | Adapt CAD geometry to Three.js, Babylon.js, or Pixi3D, export GLB/packets, import KiCad PCBs & heal STEP. |
| [`@barocss/cad-react`](packages/barocss-cad-react) | Tier 2 | MIT | Author parametric CAD in headless JSX (`/dsl`) and embed `<CadEmbed />`, `<CadViewport />`, `<CadDrawing />` (`/sdk`). |
| [`@barocss/viewer`](packages/barocss-viewer) | Tier 2 | MIT | Embed a framework-agnostic CAD review viewport with selection, inspection, and review snapshots. |
| [`@barocss/gpu`](packages/barocss-gpu) | Tier 2 | MIT | Render PBR scenes, MatCap shading, shadows, and DFM compute analyses with WebGPU. |
| [`@barocss/cad-frames`](packages/barocss-cad-frames) | Tier 2 | MIT | Model structural frames, weldments, standard profile tables, gussets, end caps, and CSV cut lists. |
| [`@barocss/cad-sheet`](packages/barocss-cad-sheet) | Tier 2 | MIT | Design sheet-metal enclosures (flanges, hems, jogs, louvers), unfold K-factor flat DXFs, and nest blanks. |
| [`@barocss/cad-parts`](packages/barocss-cad-parts) | Tier 2 | MIT | Generate standard mechanical parts (gears, drives, shafts, bearings, springs, cams) and ISO 286 fits. |
| [`@barocss/cad-cae`](packages/barocss-cad-cae) | Tier 2 | MIT | Run FEA, thermal/CFD, 3/5-axis CAM, DFM/cost, mold, tolerance stack-up, robotics IK, and multiphysics. |
| [`@barocss/physics`](packages/barocss-physics) | Tier 2 | MIT | Run bounded fixed-step engineering physics checks. |
| [`@barocss/cad-model`](packages/barocss-cad-model) | Tier 2 | MIT | Author editable `.bcad` parametric documents, assemblies, drawings, engineering checks, and AI agent tools. |
| [`@barocss/cad-cli`](packages/barocss-cad-cli) | Tier 2 | MIT | Run the headless `barocss-cad` CLI (`check`, `export`, `export-snapshot`, `run`) and stdio JSON-RPC 2.0 MCP server. |

## Ecosystem Repositories (4-Repo Federation)

This repository (`barocss/cad`) hosts **strictly the 13 publishable MIT SDKs** and starter kits (`examples/starters/`). Product applications, documentation, and commercial cloud services live in dedicated sibling repositories consuming `@barocss/*` releases:

- **Documentation & Showcase (`MIT`)**: [`barocss/cad-docs`](https://github.com/barocss/cad-docs) — VitePress guides, 77 interactive kernel visualizers, `/llms*.txt`, and starter kits.
- **Studio Applications & Desktop**: [`barocss/cad-studio`](https://github.com/barocss/cad-studio) — CAD Studio, BaroCSS Review (`cad-viewer`), Casual Studio, Tauri v2 Desktop app, `@barocss/cad-worker`, and `@barocss/studio-ui`.
- **Cloud API (`Private Commercial`)**: `barocss/cad-cloud` — Serverless Headless CAD API (`/v1/evaluate`, `/v1/drawing`, `/v1/dxf-to-step`, `/v1/dfm-quote`).

## Run from Source

Use Node.js **22.19.0** and pnpm **9.15.4**.

```sh
git clone https://github.com/barocss/cad.git
cd cad
pnpm install --frozen-lockfile
pnpm type-check
pnpm build:library
pnpm check:release:pack
pnpm test:starters
```

## Documentation & Governance

- **Public documentation & guides**: [`barocss/cad-docs`](https://github.com/barocss/cad-docs)
- **Versioning, SemVer policy & release runbook**: [`VERSIONING.md`](VERSIONING.md) · [`CHANGELOG.md`](CHANGELOG.md) · [`Multi-Agent Repo Topology`](docs/engineering/multi-agent-repo-topology.md)
- **Kernel benchmarks & capability contracts**: [`packages/barocss-cad/BENCHMARKS.md`](packages/barocss-cad/BENCHMARKS.md) · [`fillet-shell-capabilities.md`](packages/barocss-cad/docs/fillet-shell-capabilities.md) · [`boolean-capabilities.md`](packages/barocss-cad/docs/boolean-capabilities.md)
- **Issues**: [CAD Issues](https://github.com/barocss/cad/issues)

## License

[MIT](LICENSE). Copyright (c) 2026 easylogic.
