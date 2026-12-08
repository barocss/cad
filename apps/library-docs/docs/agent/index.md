# Designing with the AI Copilot

BaroCSS CAD's AI Copilot works directly on the live `.bcad` document using the exact same parametric modeling, drawing, DFM, and inspection commands you use in Studio. Every geometry edit is validated by the B-Rep kernel — never approximated meshes.

## Three AI runtime modes (Provider-Agnostic)

Switch runtimes directly from the Chat header without restarting Studio:

1. **Browser AI Runner (BYOK).** Connect directly from the browser using your own Anthropic, OpenAI, or Gemini API key. Runs the full tool loop client-side with automatic multi-angle visual self-verification.
2. **Local CLI bridge.** Connect Studio to your signed-in local CLI session without exposing credentials to the browser.
3. **External coding agents (MCP).** Connect Claude Code or other MCP-compatible agents directly to `.bcad` files — see [Headless CLI & MCP Server](/agent/cli) for 1-command setup.

## Instant CAD (0 ms offline local parametric copilot)

Even without connecting an external API key or cloud runtime, click **Instant CAD** in the AI Chat header to switch into the zero-latency offline parametric copilot (click **Agent Chat** to switch back):

- *Prompt-to-B-Rep in 0 ms*: Describe a bracket, flange, housing, or plate (in English or Korean) to synthesize a watertight parametric `.bcad` solid with automatic DFM checks and a visual **Feature DAG**.
- *Incremental follow-ups & bidirectional Specs sync*: Send follow-up edits (such as height/wall adjustments or bolt-size changes) or drag sliders in the left **Specs** tab — both stay synchronized so subsequent prompts build on top of your latest slider values.
- *Per-turn restore & undo*: Restore any earlier turn snapshot or step back with **Undo** without losing your chat history, or start fresh with **Clear chat**.

![Instant CAD offline parametric copilot generating a 60 x 60 x 8 mm NEMA-17 bracket with four M4 holes, synchronized Specs parameters, DFM pass readout, and interactive Feature DAG](/shots/agent/instant-parametric-copilot.jpg)

## ⌘K 3D Spatial Pin & Floating Proposal Bar

You do not need to type coordinates or feature IDs in a sidebar chat:

1. Select any face, edge, or body in the 3D viewport and press <kbd>⌘K</kbd> (`Ctrl+K`).
2. The **3D Spatial Pin** inline prompt anchors directly to the picked geometry, automatically attaching its persistent face/edge identity, surrounding model context, and a live viewport capture.
3. Describe the edit (for example, `"add 2 mm fillets around this pocket"` or `"mount four M5 holes 8 mm from the corners"`).
4. Review structural edits right on the canvas in the **Floating Proposal Review Bar** with **Preview**, **Accept**, and **Reject**.

Need multiple design directions at once? Open the [Generative Variant Explorer](/agent/variants) to evaluate parallel candidates with live parameter sliders.

## What the agent can do

- **Model & edit parametrically:** Run any Studio command, author parametric features, place assembly parts and mates, edit 2D drawings, and manipulate SubD cages.
- **Inspect exact geometry & visuals:** Query feature trees, persistent face/edge references, exact distances, mass properties, interference, wall thickness, draft angles, DFM reports, and multi-angle renders.
- **Maintain the design brief:** Track user-stated vs. agent-assumed parameters and run hard/soft requirement checks automatically. User-stated values are never silently overwritten.
- **Work from images & drawings:** Attach up to four PNG, JPEG, WebP, or GIF files per turn to trace profiles into solids or create confirmable draft features.
- **Load verified Shop Rows:** Attach a JSON rows file and ask the agent to load it (see [Shop rows](/studio/rows)).

## Guardrails & autonomy (L1–L4)

- **People own shop standards:** The agent cannot fabricate or load its own fastener/casting tables (`[ROWS_NOT_FROM_PERSON]`).
- **Explicit approval for high-impact edits:** At default autonomy (`L2`), single-feature parameter tweaks and initial empty-part builds apply directly (with instant **Undo**). Structural edits, assemblies, mates, drawings, robot settings, and locked parts always wait in a reviewable proposal. See [Proposals and autonomy](/agent/proposals).
- **Concurrent editing:** Keep modeling while a turn runs — non-colliding changes merge automatically, while colliding edits surface cleanly as proposals.
- **Task Run approval history & repair:** For multi-step task runs, expand **Approval history** inside the chat panel to inspect previously approved checkpoints, click **Check working model** to re-verify your current geometry against approved requirements, and click **Prepare repair** if subsequent manual edits caused a regression.

## Example turn flow

These captures show the deterministic proposal lifecycle exercised against the real tool layer:

1. *"A 60 × 40 plate, 8 thick."* On an empty part at `L2`, the initial build applies directly with an **Applied by the agent** toast and one-click **Undo**.

   ![The first build applied directly, with the Applied by the agent toast](/shots/agent/turn-applied.jpg)

2. *"Make it 10 thick, with an 8 mm hole in the middle."* Because this combines a dimension change with a new structural feature, `L2` refuses direct mutation and returns **P1** for visual preview and approval.

   ![The chat column showing thinking, tool calls, the refused direct batch, and proposal P1](/shots/agent/proposals/refused-then-proposed.png)

Continue to [Claude Code, Codex & Live Studio MCP](/guide/claude-codex-mcp), [Desktop App (Tauri v2) & AI Model Router](/guide/desktop-app), [CAD Cloud, Remote MCP & ChatGPT Apps SDK](/guide/cloud-remote-mcp), [Generative Variant Explorer & Visual Self-Verification](/agent/variants), [Tools](/agent/tools), [MCP and CLI](/agent/cli), or [AI-Ready Docs (`/llms.txt`)](/agent/ai-ready).
