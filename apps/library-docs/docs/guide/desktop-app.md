---
title: Desktop App (Tauri v2) & AI Model Router
description: Complete guide to the Tauri v2 local desktop wrapper (apps/cad-desktop), the bundled localhost sidecar daemon (CORS-free AI proxy, offline Cloud/PLM vault, local MCP), and the unified AI Model Router with live Ollama discovery.
---

# Desktop App (Tauri v2) & AI Model Router

BaroCSS CAD runs both zero-install in the browser and as a lightweight **Tauri v2 native desktop app** (`apps/cad-desktop`) with OS file associations, a bundled local sidecar daemon (`127.0.0.1:52023`), and a **Unified AI Model Router** supporting Anthropic, Google Gemini, OpenAI, OpenRouter, and local Ollama / LM Studio models.

![BaroCSS CAD Studio AI Runtime popover showing Ollama local model discovery, WebGPU Ready preflight, role-based model routing, and External MCP Client config tabs](/shots/guide/desktop-model-router.jpg)

## 1. Why Tauri v2 for Local Desktop CAD

| Property | Tauri v2 (`apps/cad-desktop`) | Traditional Electron Wrapper |
| :--- | :--- | :--- |
| **Installer Footprint** | ~15–35 MB (uses OS WebView + bundled daemon) | ~180–280 MB (ships full Chromium copy) |
| **WebGPU Support** | Native **WKWebView** (macOS 14.5+/15+) & **WebView2** (Windows Chromium) with automatic WebGL2 fallback | Bundled Chromium WebGPU |
| **File System & OS Integration** | Double-click `.bcad`, `.step`, `.stp`, `.stl`, `.3mf`, `.glb` with atomic Rust temp+rename Safe Save | Requires Node IPC bridge |
| **CORS-Free BYOK & Local LLMs** | Bundled localhost sidecar proxies allowlisted AI providers & Ollama with zero browser CORS friction | Requires disabling webSecurity or custom main-process proxy |
| **Zero-Conflict UI Codebase** | Loads `apps/cad-studio/dist` directly — 100% shared frontend with web Studio | Same |

## 2. Desktop Application Structure (`apps/cad-desktop`)

```text
apps/cad-desktop/
├── package.json                       # @barocss/cad-desktop scripts (validate, build:sidecar, dev, build)
├── README.md                          # Build & signing overview
├── scripts/
│   ├── build-sidecar.mjs              # Prepares src-tauri/binaries/barocss-cad-daemon-<target-triple>
│   └── validate-desktop.mjs           # Automated integrity test for Tauri v2 config, caps & Rust IPC
└── src-tauri/
    ├── Cargo.toml                     # Rust crate (tauri v2, dialog, fs, shell plugins)
    ├── build.rs                       # tauri_build::build()
    ├── tauri.conf.json                # Product metadata, window config, CSP, externalBin, fileAssociations
    ├── capabilities/default.json      # Least-privilege Tauri v2 capability allowlist
    └── src/
        ├── main.rs                    # Desktop binary entrypoint
        └── lib.rs                     # Typed IPC commands & secret vault state
```

### Native File Associations (`tauri.conf.json`)

The bundle registers native OS handlers for:
- **Editor**: `.bcad` (`application/vnd.barocss.cad+bcad`), `.step`, `.stp` (`model/step`)
- **Viewer**: `.stl`, `.3mf`, `.glb`

### Least-Privilege Capabilities (`capabilities/default.json`)

Sidecar process execution is restricted strictly to `binaries/barocss-cad-daemon`:

```json
{
  "identifier": "default",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "dialog:default",
    "fs:allow-read-file",
    "fs:allow-write-file",
    {
      "identifier": "shell:allow-spawn",
      "allow": [{ "name": "binaries/barocss-cad-daemon", "sidecar": true, "args": true }]
    }
  ]
}
```

### Rust IPC Commands (`src-tauri/src/lib.rs`)

| Command | Arguments | Return Value & Behavior |
| :--- | :--- | :--- |
| `get_desktop_runtime_info` | *(none)* | Returns `{ appName, version, os, arch, daemonUrl, mcpDiscoveryPath, supportedExtensions }`. |
| `read_local_cad_file` | `path: string` | Validates extension allowlist (`bcad`, `step`, `stp`, `stl`, `3mf`, `glb`, `dxf`, `svg`) and returns `{ path, fileName, bytes }`. |
| `write_local_cad_file` | `path: string`, `bytes: number[]` | Validates extension allowlist, writes to `<path>.<pid>.tmp`, and atomically renames over `<path>`. |
| `store_provider_secret` | `provider: string`, `apiKey: string` | Stores or clears provider API keys in desktop vault state. |
| `load_provider_secret` | `provider: string` | Retrieves stored key for the requested provider. |

## 3. Bundled Local Desktop Daemon (`desktopDaemon.ts`)

Both the Tauri sidecar (`binaries/barocss-cad-daemon`) and standalone local web development can launch the unified local daemon:

```bash
# Start the unified local daemon on http://127.0.0.1:52023
pnpm --filter @barocss/cad-studio-app run desktop-daemon
```

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `BAROCSS_DESKTOP_DAEMON_HOST` | `127.0.0.1` | Localhost bind address (keep loopback-only for local desktop security). |
| `BAROCSS_DESKTOP_DAEMON_PORT` | `52023` | Daemon HTTP port. |
| `BAROCSS_DESKTOP_DATA_DIR` | `~/.barocss/desktop-vault` | Disk directory for offline-first Cloud projects, Team Libraries, and PLM revisions. |

### Automatic Bridge Discovery (`~/.barocss/mcp-bridge.json`)

On startup, the daemon atomically writes `~/.barocss/mcp-bridge.json` (and deletes it cleanly on graceful shutdown) so external CLI tools and IDEs can auto-discover the running desktop app:

```json
{
  "schema": "barocss-desktop-bridge",
  "version": 1,
  "pid": 48210,
  "url": "http://127.0.0.1:52023",
  "mcpUrl": "http://127.0.0.1:52023/mcp",
  "cloudApiUrl": "http://127.0.0.1:52023/api/v1",
  "aiProxyUrl": "http://127.0.0.1:52023/api/ai-proxy",
  "startedAt": "2026-12-07T01:28:00.000Z"
}
```

### Unified Daemon HTTP API

| Endpoint | Method | Role |
| :--- | :--- | :--- |
| `/health` & `/api/desktop/info` | `GET` | Daemon readiness, PID, active service URLs, and discovery file path. |
| `/api/ai-proxy/models?baseUrl=...` | `GET` | Queries an OpenAI-compatible or Ollama `/v1/models` endpoint (default `http://127.0.0.1:11434/v1`) and normalizes `{ ok, baseUrl, models: [{ id, ownedBy }] }`. |
| `/api/ai-proxy/chat` | `POST` | Forwards `{ targetUrl, headers, payload }` to allowlisted AI providers without browser CORS restrictions. |
| `/api/v1/*` | `GET/POST/PUT/DELETE` | Proxies directly to the embedded persistent `CloudPlmServer` (`libraries`, `projects`, `shares`, `collab/rooms`, `plm/vault`). |
| `/mcp` | `POST` | Lightweight local JSON-RPC 2.0 MCP endpoint (`initialize`, `tools/list`, `tools/call` for `desktop_status` and `vault_libraries_list`). |

::: warning Strict AI Proxy Host Allowlist
To prevent SSRF, `/api/ai-proxy/*` rejects any URL whose hostname is not in the explicit allowlist (`api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`, `openrouter.ai`, `127.0.0.1`, `localhost`, `[::1]`) with `HTTP 403`.
:::

## 4. Unified AI Model Router & Local Ollama Setup

Studio's **AI Runtime** popover (`apps/cad-studio/src/ui/AiRuntimePopover.tsx` + `AiModelRouterSection.tsx`) gives users full control over cloud and air-gapped local LLMs from one panel.

### Supported Providers & Default Models

| Provider ID | Display Label | Default Model | Recommended Presets |
| :--- | :--- | :--- | :--- |
| `anthropic` | Anthropic | `claude-sonnet-4-5` | `claude-sonnet-4-5`, `claude-opus-4-6`, `claude-haiku-4-5` |
| `google` | Google Gemini | `gemini-2.5-pro` | `gemini-2.5-pro`, `gemini-2.5-flash` |
| `openai` | OpenAI | `gpt-4.1` | `gpt-4.1`, `o4-mini`, `gpt-4.1-mini` |
| `openrouter` | OpenRouter | `anthropic/claude-sonnet-4.5` | `anthropic/claude-sonnet-4.5`, `google/gemini-2.5-pro`, `openai/gpt-4.1` |
| `openai-compatible` | Ollama / Local OpenAI-compatible | `qwen2.5-coder:32b` | `qwen2.5-coder:32b`, `llama3.3:70b`, `deepseek-r1:32b` |

### Multi-Role Model Routing (`Planning` · `Fast Edit` · `Vision QA`)

CAD workflows have three distinct latency and reasoning profiles. Inside the **Model Router** section, you can leave roles blank (inheriting your primary BYOK model) or assign dedicated models per role:

- **Planning**: Complex multi-body architectures, constraint sketches, and assembly mates (e.g. `claude-opus-4-6` or `gemini-2.5-pro`).
- **Fast Edit**: Interactive dimension changes, fillets, and hole patterns (e.g. `claude-haiku-4-5`, `gemini-2.5-flash`, or local `qwen2.5-coder:32b`).
- **Vision QA**: Inspecting multi-angle `render_preview` captures and reference photos (e.g. `gemini-2.5-pro` or `gpt-4.1`).

Settings persist locally in `localStorage` under `studio.aiRuntime` (`readAiRuntimeSettings` / `writeAiRuntimeSettings`) and resolve cleanly via `resolveRoleModel(settings, 'planning' | 'fastEdit' | 'visionQa')`. API keys stay strictly on your machine and are never uploaded to BaroCSS servers.

### Step-by-Step: Running 100% Offline with Ollama

1. Install [Ollama](https://ollama.com/) and pull a strong tool-calling coding model:
   ```bash
   ollama pull qwen2.5-coder:32b
   ```
2. If connecting directly from a browser tab (without the desktop sidecar proxy), start Ollama with CORS enabled for localhost:
   ```bash
   OLLAMA_ORIGINS="http://127.0.0.1:52020,http://localhost:52020" ollama serve
   ```
3. In CAD Studio, open the **AI Runtime** pill in the Chat header:
   - Choose **BYOK** (or **Auto**).
   - Select **Ollama / Local OpenAI-compatible**.
   - Confirm endpoint `http://127.0.0.1:11434/v1` (API key can stay blank).
   - Click **Detect Ollama / Local** — Studio queries `/v1/models`, shows `Found N models`, and renders clickable model chips.
   - Click any chip (for example `qwen2.5-coder:32b`) to activate it immediately.

### WebGPU Hardware Preflight & One-Click MCP Config Copy

- **WebGPU Preflight Badge**: Automatically probes `navigator.gpu` and WebGL2 (`detectWebGpuCapability()`), displaying **WebGPU Ready** (green) or **WebGL2 Fallback** directly inside the Model Router header.
- **External MCP Clients**: Switch between **Claude** (JSON) and **Codex** (TOML) tabs and click **Copy MCP Config** or **Copy init CLI** to connect external coding agents without hunting through docs.

## 5. Building & Packaging Native Installers

### Prerequisites

- Node.js 22+ and `pnpm`
- Rust toolchain (`rustc >= 1.77`, `cargo`)
- Tauri v2 CLI (`cargo install tauri-cli --version "^2.0.0"`)
- Platform build tools: Xcode Command Line Tools (macOS), MSVC Build Tools + WebView2 (Windows), or `libwebkit2gtk-4.1-dev` (Linux)

### Commands

```bash
# 1. Validate Tauri v2 config, capabilities, file associations & Rust entrypoints
pnpm --filter @barocss/cad-desktop run validate

# 2. Build the sidecar launcher for the host target triple
pnpm --filter @barocss/cad-desktop run build:sidecar

# 3. Launch native Tauri dev window (connects to Studio Vite dev server)
pnpm --filter @barocss/cad-desktop run dev

# 4. Build production Studio bundle + native .dmg / .msi / .AppImage installers
pnpm --filter @barocss/cad-desktop run build
```

## Related Guides

- [Claude Code, Codex & Live Studio MCP](/guide/claude-codex-mcp)
- [CAD Cloud, Remote MCP & ChatGPT Apps SDK](/guide/cloud-remote-mcp)
- [Embedding & Self-Hosting](/guide/embedding)
