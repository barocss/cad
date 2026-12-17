# `@barocss/cad-cli` (`barocss-cad`)

Headless CLI and structured stdio JSON-RPC 2.0 MCP server for external AI coding agents and CI workflows.

## CLI Subcommands

- `barocss-cad check <file.bcad>`: Strict B-rep validity (`checkBrep(..., { strict: true })`), drawing diagnostics, assembly mate/interference checks, and specification requirement checks (`0` ok, `1` error/refusal, `2` usage, `3` hard requirement failure).
- `barocss-cad export <file.bcad> --format step|stl|glb|svg|dxf|pdf --out <path>`: Deterministic CAD geometry & 2D drawing export.
- `barocss-cad export-snapshot <file.bcad>`: Deterministic typed JSON snapshot per body (`volumeMm3`, `surfaceAreaMm2`, `bboxMm`, `topology.counts`, `eulerGenus`, `sha256`, `refusals`, `snapshotSha256`).
- `barocss-cad commands --schemas`: Machine-readable JSON Schema catalog for all modeling, assembly, inspection, and MCP commands.
- `barocss-cad run <script.js|->`: Headless parametric build script execution.
- `barocss-cad mcp [--structured] [--doc <file.bcad>]`: Stdio JSON-RPC 2.0 MCP server (`initialize`, `tools/list`, `tools/call`) with typed `inputSchema`/`outputSchema` and deterministic refusals.

## Agent Skills & Marketplace Installation

- **Plugin Marketplace**: `/plugin marketplace add barocss/cad` (Claude Code) or `copilot plugin install barocss/cad` (GitHub Copilot).
- **`npx skills` CLI**: `npx skills add barocss/cad` (discovers `skills/barocss-*/SKILL.md`; update via `npx skills update`).
- **Built-in `init` command**: `barocss-cad init --client claude,codex,copilot --workflows` (installs core + 5 workflow skills and registers the stdio MCP server).
- **Skill Regression Evals**: `node evals/run-evals.mjs` runs 1:1 MCP workflow evals and before/after pass-rate comparison (`--compare`).
