# BaroCSS CAD Desktop (`apps/cad-desktop`)

Tauri v2 native desktop shell wrapping `@barocss/cad-studio-app` with:

- **Native WebGPU Rendering**: macOS 14.5+/15+ WKWebView & Windows WebView2 (automatic WebGL2 fallback when WebGPU is unavailable).
- **Bundled Local Sidecar Daemon (`barocss-cad-daemon`)**: runs on `http://127.0.0.1:52023`, exposing local offline-first Cloud/PLM storage, CORS-free AI provider proxying (Anthropic, OpenAI, Google Gemini, OpenRouter, Ollama/LM Studio), and a local MCP bridge with discovery at `~/.barocss/mcp-bridge.json`.
- **Native File Associations & Atomic Safe Save**: `.bcad`, `.step`, `.stp`, `.stl`, `.3mf`, `.glb`.

## Local Development

```bash
# Validate Tauri v2 config & capabilities
pnpm --filter @barocss/cad-desktop run validate

# Prepare the local sidecar launcher
pnpm --filter @barocss/cad-desktop run build:sidecar

# Start the unified local desktop daemon directly (for web or desktop dev)
pnpm --filter @barocss/cad-studio-app run desktop-daemon
```

## Native Packaging Prerequisites

1. Rust toolchain (`rustc >= 1.77`, `cargo`)
2. Tauri v2 CLI (`cargo install tauri-cli --version "^2.0.0"`)
3. Run `pnpm --filter @barocss/cad-desktop run build` to produce signed `.dmg` / `.msi` / `.AppImage` installers.
