---
title: Claude Code, Codex & Live Studio MCP
description: Complete engineering guide to installing the official barocss-cad SKILL.md, registering the structured stdio MCP server in Claude Code and OpenAI Codex, and running the bi-directional SSE Live CAD Studio bridge.
---

# Claude Code, Codex & Live Studio MCP

Run BaroCSS CAD directly from **Claude Code**, **OpenAI Codex**, **Cursor**, or any stdio JSON-RPC 2.0 MCP coding agent while watching every parametric B-rep edit stream into a live WebGPU CAD Studio viewport in under 50 ms — and click faces or edges in Studio so your agent knows the exact geometry you mean.

<McpSetupTabs />

![Bi-directional MCP live sync in BaroCSS CAD Studio showing live_mounting_bracket.bcad and clicked face selection](/shots/guide/claude-codex-live-mcp.jpg)

## Architecture Overview

The local AI engineering workflow separates **deterministic B-rep authoring** (headless CLI + MCP) from **interactive 3D visualization and picking** (CAD Studio) through an atomic `.bcad` file and a lightweight bi-directional HTTP/SSE bridge:

```text
Claude Code / OpenAI Codex / Cursor
  │  reads SKILL.md (4-stage engineering protocol)
  │  speaks JSON-RPC 2.0 over stdio
  ▼
barocss-cad mcp --structured --workspace <dir> --doc <part.bcad> --bridge-url http://127.0.0.1:52024
  │  1. parametric modeling, strict B-rep `check`, STEP/STL/GLB/DXF/PDF export
  │  2. atomic write (temp + rename) to <part.bcad>
  │  3. calls `studio_selection` -> GET /api/mcp-live-selection (or .barocss-selection.json sidecar)
  ▼
barocss-cad studio <part.bcad> --port 52024   (or Vite dev with CAD_STUDIO_MCP_DOC=<part.bcad>)
  │  fs.watch(dirname) + 20 ms debounce -> pushes SSE `doc-updated` (< 50 ms)
  │  POST /api/mcp-live-selection <- Studio pushes clicked faces/edges/bodies/instances
  │  POST /api/mcp-live-doc       <- Studio manual write-back (atomic)
  ▼
BaroCSS CAD Studio (WebGPU / WebGL2)
  useMcpLiveBridge() -> EventSource('/api/mcp-live-doc/stream') + selection sync
```

## 1. One-Command Setup (`barocss-cad init`)

The `barocss-cad init` subcommand installs the official `barocss-cad` `SKILL.md` and idempotently registers the structured stdio MCP server for Claude Code and/or OpenAI Codex **without clobbering existing MCP servers, TOML sections, or comments**.

```bash
# Install for both Claude Code and OpenAI Codex (user scope)
barocss-cad init --client claude,codex

# Or from the monorepo root without a global install
node packages/barocss-cad-cli/bin/barocss-cad.mjs init --client claude,codex
```

### All `barocss-cad init` Flags

| Flag | Values / Default | Purpose |
| :--- | :--- | :--- |
| `--client`, `--clients` | `claude` \| `codex` \| `claude,codex` \| `all` (default: `all`) | Target coding agent(s) to configure. |
| `--scope` | `user` \| `project` (default: `user`) | `user` writes into `$HOME`; `project` writes repo-scoped `.mcp.json`, `.codex/config.toml`, and project skills. |
| `--workspace <dir>` | Optional path | Binds `--workspace <dir>` into the registered MCP command args so `workspace_list` discovers all `.bcad` files in that folder. |
| `--doc <file.bcad>` | Optional path | Pre-binds a default `.bcad` document for single-part sessions. |
| `--bridge-url <url>` | Optional URL (e.g. `http://127.0.0.1:52024`) | Points `studio_selection` at your running live CAD Studio bridge. |
| `--command <bin>` | Default: `barocss-cad` | Override the executable path (for example, an absolute path to `bin/barocss-cad.mjs` or `node`). |
| `--home <dir>` / `--project <dir>` | Optional paths | Override target `$HOME` or project root (useful for CI, dotfiles repos, or isolated environments). |
| `--dry-run` | Flag | Print the structured JSON change plan without writing any files. |

### Exact Files Written by `init`

| Client | Scope | Skill File (`SKILL.md`) | MCP Registration File |
| :--- | :--- | :--- | :--- |
| **Claude Code** | `user` | `~/.claude/skills/barocss-cad/SKILL.md` | `~/.claude.json` (`mcpServers["barocss-cad"]`) |
| **Claude Code** | `project` | `<project>/.claude/skills/barocss-cad/SKILL.md` | `<project>/.mcp.json` (`mcpServers["barocss-cad"]`) |
| **OpenAI Codex** | `user` | `~/.agents/skills/barocss-cad/SKILL.md` | `~/.codex/config.toml` (`[mcp_servers.barocss_cad]`) |
| **OpenAI Codex** | `project` | `<project>/.agents/skills/barocss-cad/SKILL.md` | `<project>/.codex/config.toml` (`[mcp_servers.barocss_cad]`) |

Running `barocss-cad init` a second time with the same options is a clean no-op (`"action": "unchanged"` on every file):

```json
{
  "schema": "barocss-cad-init",
  "version": 1,
  "ok": true,
  "scope": "user",
  "dryRun": false,
  "clients": ["claude", "codex"],
  "mcpServer": {
    "name": "barocss-cad",
    "command": "barocss-cad",
    "args": ["mcp", "--structured", "--workspace", "/path/to/parts"]
  },
  "files": [
    { "client": "claude", "kind": "skill", "path": "/Users/you/.claude/skills/barocss-cad/SKILL.md", "action": "created" },
    { "client": "claude", "kind": "mcp-config", "path": "/Users/you/.claude.json", "action": "updated" },
    { "client": "codex", "kind": "skill", "path": "/Users/you/.agents/skills/barocss-cad/SKILL.md", "action": "created" },
    { "client": "codex", "kind": "mcp-config", "path": "/Users/you/.codex/config.toml", "action": "updated" }
  ]
}
```

### Manual Configuration Reference

::: code-group

```json [Claude Code (.mcp.json / ~/.claude.json)]
{
  "mcpServers": {
    "barocss-cad": {
      "type": "stdio",
      "command": "barocss-cad",
      "args": [
        "mcp",
        "--structured",
        "--workspace",
        "/absolute/path/to/cad-project",
        "--bridge-url",
        "http://127.0.0.1:52024"
      ]
    }
  }
}
```

```toml [OpenAI Codex (~/.codex/config.toml)]
[mcp_servers.barocss_cad]
command = "barocss-cad"
args = [
  "mcp",
  "--structured",
  "--workspace",
  "/absolute/path/to/cad-project",
  "--bridge-url",
  "http://127.0.0.1:52024"
]
```

```json [Cursor (.cursor/mcp.json)]
{
  "mcpServers": {
    "barocss-cad": {
      "command": "barocss-cad",
      "args": [
        "mcp",
        "--structured",
        "--workspace",
        "./cad"
      ]
    }
  }
}
```

:::

::: tip Running Directly from a Cloned Repository
If `barocss-cad` is not on your global `PATH`, build the CLI once (`pnpm --filter @barocss/cad-cli build`) and register `command: "node"` with `args: ["/abs/path/to/packages/barocss-cad-cli/bin/barocss-cad.mjs", "mcp", "--structured", ...]`, or set `BAROCSS_CAD_USE_DIST=1` for instant startup from `dist/cli.mjs`.
:::

## 2. The Official `barocss-cad` Skill (`SKILL.md`)

Installing the MCP server gives an agent **tools**; installing `SKILL.md` gives it **mechanical engineering discipline**. The bundled skill (`packages/barocss-cad-cli/skills/barocss-cad/SKILL.md`) enforces a repeatable 5-step engineering protocol:

1. **Inspect Workspace & Selection First**:
   - Call `workspace_list` to discover `.bcad` files in the project directory and identify the active document.
   - Call `studio_selection` whenever the user says *"fillet this edge"*, *"add holes on this face"*, or *"thicken the selected body"*.
   - Open existing models with `doc_open` or create a fresh parametric document with `doc_create`.
2. **Model Parametrically (No Magic Numbers)**:
   - Declare driving variables first via `parameter_set` (for example `flange_r`, `flange_t`, `stator_r`, `stator_h`, `bore_r`, `bolt_r`).
   - Author features via `feature_add`, `feature_modify`, or deterministic scripts via `replay_script` referencing `{ "parameter": "<name>" }`.
   - Call `commands_schemas` whenever exact command field ranges or selection requirements are needed.
3. **Pass the Strict B-rep & Manufacturing Gate (`check`)**:
   - Run `check` after every structural milestone.
   - Never treat a part as finished until `check` returns `"ok": true` and `"exitCode": 0` (closed manifold B-rep, positive volume, zero self-intersections, zero hard requirement failures).
4. **Verify Visually Across Multiple Views**:
   - Call `render_preview` (`isometric`, `front`, `top`, `right`, or `sheet`) to visually confirm proportions, bolt clearances, and hole symmetry.
   - When reverse-engineering from a photo or sketch, call `compare_picture` to quantify 2D silhouette IoU, Chamfer distance, and bounding-box match.
5. **Save & Export Manufacturing Deliverables**:
   - Persist validated geometry with `doc_save` (which streams live into CAD Studio over SSE).
   - Export manufacturing outputs via `export_step` (ISO 10303 AP214), `export_stl` (binary 3D-printing mesh), or `export_asset` (`glb`, `svg`, `dxf`, `pdf`).

## 3. Bi-Directional Live Studio Bridge

You can run the live SSE bridge either as a **standalone CLI server** (`barocss-cad studio`) or embedded in the **Studio Vite dev server** (`CAD_STUDIO_MCP_DOC`).

### Option A — Standalone Bridge (`barocss-cad studio`)

```bash
# Watch a single .bcad file and serve built Studio static assets if available
barocss-cad studio ./parts/mounting_bracket.bcad --port 52024 --static-dir apps/cad-studio/dist

# Or watch an entire workspace directory of .bcad files
barocss-cad studio ./parts --port 52024
```

### Option B — Live Dev Server Mode

```bash
CAD_STUDIO_MCP_DOC=/absolute/path/to/mounting_bracket.bcad pnpm --filter @barocss/cad-studio-app dev
```

Open `http://127.0.0.1:52020`. `useMcpLiveBridge` detects the active bridge on startup, opens an `EventSource` to `/api/mcp-live-doc/stream`, and switches automatically to sub-50 ms live pushes (with graceful 800 ms polling fallback if SSE is unavailable).

### Bridge HTTP & SSE Endpoints

| Endpoint | Method | Purpose |
| :--- | :--- | :--- |
| `/api/mcp-live-doc/status` | `GET` | Returns `{ active, ready, bidirectional, sse, fileName, docPath, stamp, mtimeMs, sizeBytes, selectionUpdatedAt }`. |
| `/api/mcp-live-doc/stream` | `GET` | `text/event-stream` SSE channel pushing `status`, `doc-updated` (triggered by `fs.watch` + 20 ms debounce), and `selection-updated` events. |
| `/api/mcp-live-doc` | `GET` | Streams raw `.bcad` binary container bytes with `x-mcp-filename` and `x-mcp-stamp` headers. |
| `/api/mcp-live-doc` | `POST` | Accepts `.bcad` bytes saved manually in Studio, writes atomically to disk, and broadcasts `doc-updated`. |
| `/api/mcp-live-selection` | `GET` / `POST` | Stores and returns the user's current 3D viewport selection (`bodies`, `faces`, `edges`, `instances`, `direct`, `updatedAt`). Also writes `.barocss-selection.json` beside the `.bcad` file for offline sidecar lookup. |
| `/api/mcp-live-workspace` | `GET` | Lists `.bcad` files in `workspaceDir` with size, mtime, and `active` flag. |

### How Viewport Selection Handoff Works

When a user clicks a face, edge, or body in CAD Studio while the bridge is active:

1. Studio debounces the selection change (120 ms) and sends a `POST /api/mcp-live-selection` payload:

```json
{
  "fileName": "live_mounting_bracket",
  "bodies": [],
  "faces": ["body0:face9"],
  "edges": [],
  "instances": [],
  "direct": [],
  "updatedAt": "2026-12-07T01:23:11.302Z"
}
```

2. The bridge stores the snapshot in memory, broadcasts `event: selection-updated` over SSE, and persists `.barocss-selection.json` in the document's directory.
3. In Claude Code or Codex, the agent calls `studio_selection` (via `--bridge-url`, `BAROCSS_STUDIO_BRIDGE_URL`, or automatic sidecar fallback) and immediately receives `"faces": ["body0:face9"]` with `"source": "bridge-http"` or `"sidecar"`.

## 4. Complete Structured MCP Tool Catalog (`barocss-cad mcp`)

`barocss-cad mcp --structured` exposes 19 strongly typed JSON-RPC 2.0 tools (every tool defines both `inputSchema` and `outputSchema` plus MCP `annotations`):

| Group | Tools |
| :--- | :--- |
| **Workspace & Live Studio** | `workspace_list`, `studio_selection`, `doc_create`, `doc_open`, `doc_save` |
| **Parametric Modeling** | `parameter_set`, `feature_add`, `feature_modify`, `commands_schemas` |
| **Scripts & Reproducibility** | `export_script`, `replay_script` |
| **Verification & Visual QA** | `check`, `export_snapshot`, `render_preview`, `compare_picture` |
| **CAD & Manufacturing I/O** | `import_step`, `export_step`, `export_stl`, `export_asset` |

### End-to-End JSON-RPC 2.0 Session Example

```json
// 1. Create a bound document
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"doc_create","arguments":{"path":"/tmp/motor_mount.bcad"}}}

// 2. Define parametric variables first
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"parameter_set","arguments":{"add":{"flange_r":52,"flange_t":10,"stator_r":34,"stator_h":42,"bore_r":14,"bolt_r":3.4}}}}

// 3. Author parametric flanged housing + bore + 4 bolt holes
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"feature_add","arguments":{"features":[
  {"kind":"sketch","profile":"circle","center":[0,0],"radius":{"parameter":"flange_r"}},
  {"kind":"extrude","sketch":0,"height":{"parameter":"flange_t"}},
  {"kind":"sketch","profile":"circle","center":[0,0],"radius":{"parameter":"stator_r"}},
  {"kind":"extrude","sketch":2,"height":{"parameter":"stator_h"},"from":0},
  {"kind":"union","left":{"node":1,"side":"solid"},"right":{"node":3,"side":"solid"}},
  {"kind":"hole","parent":{"node":4,"side":"solid"},"center":[0,0],"radius":{"parameter":"bore_r"}},
  {"kind":"hole","parent":{"node":5,"side":"solid"},"center":[44,0],"radius":{"parameter":"bolt_r"}},
  {"kind":"hole","parent":{"node":6,"side":"solid"},"center":[-44,0],"radius":{"parameter":"bolt_r"}},
  {"kind":"hole","parent":{"node":7,"side":"solid"},"center":[0,44],"radius":{"parameter":"bolt_r"}},
  {"kind":"hole","parent":{"node":8,"side":"solid"},"center":[0,-44],"radius":{"parameter":"bolt_r"}}
]}}}

// 4. Verify strict B-rep gate (must return ok: true, exitCode: 0)
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"check","arguments":{}}}

// 5. Read the user's clicked face from live CAD Studio
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"studio_selection","arguments":{}}}

// 6. Export manufacturing STEP AP214
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"export_step","arguments":{"out":"/tmp/motor_mount.step"}}}
```

## 5. Refusal Recovery & Troubleshooting

| Symptom / Refusal Code | Root Cause & Fix |
| :--- | :--- |
| `COMMAND_STALE` / `EDIT_STALE` | Studio or another agent modified the `.bcad` file after your last read. Call `doc_open` or `export_snapshot` to fetch the fresh 16-hex `revision`, then retry. |
| `FILLET_RADIUS_TOO_LARGE` / edge failure | Fillet radius exceeds adjacent wall thickness or chord length. Reduce the radius or apply fillets after Boolean cuts. |
| `NON_MANIFOLD` / open shell | Sketch contour is not closed or two bodies meet along a zero-thickness tangent edge. Add a small overlap (e.g. `0.2 mm`) before `union` and re-run `check`. |
| `studio_selection` returns `source: "none"` | Ensure either `barocss-cad studio` or Vite with `CAD_STUDIO_MCP_DOC` is running, and pass `--bridge-url http://127.0.0.1:52024` (or save inside the same folder so `.barocss-selection.json` is discovered automatically). |
| Studio does not auto-reload | Open DevTools Network tab and confirm `GET /api/mcp-live-doc/status` returns `"active": true, "sse": true`. |

## Related Guides

- [cad-mcp and cad-cli Reference](/agent/cli)
- [Desktop App (Tauri v2) & Unified AI Model Router](/guide/desktop-app)
- [CAD Cloud, Remote MCP & ChatGPT Apps SDK](/guide/cloud-remote-mcp)
- [Refusal Codes Reference](/reference/refusals)
