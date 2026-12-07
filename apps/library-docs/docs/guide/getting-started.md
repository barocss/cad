# Getting started

Design, prompt, and export your first manufacturable part in 60 seconds — right in the browser with pure TypeScript and WebGPU, zero WASM install.

## Launch Studio

From the repository root, use Node 22 and pnpm:

```bash
pnpm install
pnpm dev
```

Studio opens at `http://127.0.0.1:52020`. It runs directly from the workspace TypeScript sources with no build step required.

::: tip Renderer support
The viewport renders with WebGPU when available and falls back automatically to WebGL2. Add `?renderer=webgl2` to the URL to force WebGL2. Analysis heatmaps and the Render workspace require WebGPU; see [Limits](/reference/limits).
:::

## First 60 seconds: Quickstart or Quick-Fit

When Studio opens, you can jump straight into real geometry:

- **Templates & Quickstart.** Pick a ready-to-edit hardware starter such as **Sensor Enclosure**, **NEMA-17 Bracket**, or **Cable Guide Adapter**, or open a blank part with **New part**.
- **Quick-Fit URL mode.** Append `?mode=quickfit&preset=nema17` to tune exposed parameters with live sliders and export immediately — see [Quick-Fit & Casual Studio](/studio/quick-fit).

## Build a parametric part

1. Click **New part** in the top bar.
2. Press <kbd>B</kbd> for a box. Set **Width X** to `64`, **Depth Y** to `32`, and **Height Z** to `8`. The viewport previews live as you type.

   ![The box's fields in the HUD, previewed in the viewport](/shots/guide/getting-started/box-hud.jpg)
3. Press <kbd>Enter</kbd> to commit. The feature history records `Box 64×32×8` and the **Tree** panel lists one body.
4. Click **Top** in the view bar, then click the top face. The right inspector displays `SELECTION · FACE`.
5. Press <kbd>H</kbd> for a hole. Set **Diameter** to `8`, **Centre X** to `32`, and **Centre Y** to `16`. Wait for `preview`, then press <kbd>Enter</kbd>.

   ![The hole's preview on the top face, seen from the top, with its fields in the HUD](/shots/guide/getting-started/hole-preview.jpg)

### Add a tapped hole with verified Shop Rows

BaroCSS CAD never guesses thread drills or fastener standards silently — sizes come from explicit **Shop rows** with supplier provenance:

1. Select the top face, press <kbd>H</kbd>, and set **Type** to **Tapped**. Without loaded rows, Studio refuses transparently with `[FASTENER_SIZE_ROW]`.

   ![The HUD refusing the tapped hole: no row for M6](/shots/guide/getting-started/tapped-refused.png)
2. Press <kbd>Escape</kbd>, open **Library**, and click **Load sample fastener sizes**. **Fastener sizes** loads `M3` through `M12` with source citations.

   ![The library with the sample fastener sizes loaded](/shots/guide/getting-started/library-rows.jpg)
3. Add the tapped hole again away from the first hole — Studio resolves the exact `M6×1` thread and Ø5 tap drill.

   ![The tapped hole's fields with the M6 row: an M6×1 thread](/shots/guide/getting-started/tapped-hole.png)

See [Shop rows](/studio/rows) for all supported manufacturing tables.

## Prompt with the AI Copilot (3 runtime modes)

Studio ships a provider-agnostic AI runtime with three connection modes in the Chat header:

1. **Browser AI Runner (BYOK).** Run directly in the browser with your own API key (Anthropic, OpenAI, Gemini, OpenRouter, or local Ollama via the Model Router) — see [Desktop App (Tauri v2) & AI Model Router](/guide/desktop-app).
2. **Local CLI bridge.** Connect Studio to your local CLI session for workspace-assisted workflows.
3. **External coding agents (MCP).** Install the official `barocss-cad` skill and bi-directional live Studio bridge for Claude Code or OpenAI Codex in one command (`barocss-cad init --client claude,codex`) — see [Claude Code, Codex & Live Studio MCP](/guide/claude-codex-mcp) or [CAD Cloud, Remote MCP & ChatGPT Apps SDK](/guide/cloud-remote-mcp).

Press <kbd>⌘K</kbd> (`Ctrl+K`) with any face or edge selected to open the **3D Spatial Pin** inline prompt, or open **Chat** to describe larger changes:

- Value-only parameter tweaks apply immediately at default autonomy (`L2`) when all hard requirements pass.
- Structural changes arrive in the **Floating Proposal Review Bar** with **Preview**, **Accept**, and **Reject**, or open side-by-side in the [Generative Variant Explorer](/agent/variants).

## Save, review, and export

- **Save & Open.** Save native `.bcad` documents with full parametric history, or import STEP, IGES, STL, and OBJ files.
- **Export menu.** Use the consolidated **Export** menu in the top bar for STEP, IGES, STL, 3MF, and robot packages (URDF, MJCF, SDF, USD).
- **Draw workspace.** Switch to **Draw** in the top workspace bar for exact 2D HLR engineering sheets with auto-dimensions and SVG, PDF, or DXF export.

![The Draw workspace: orthographic views, title block, and sheet settings](/shots/guide/getting-started/drawing.jpg)

- **BaroCSS Review.** Share read-only `.bcad` files and Before/After approval diffs with teammates right in the browser — see [BaroCSS Review](/studio/review).
