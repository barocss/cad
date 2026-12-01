# Generative Variant Explorer and Visual Self-Verification

BaroCSS CAD pairs its pure-TypeScript B-Rep worker pool with closed-loop multimodal inspection so AI-assisted edits stay fast, comparable, and geometrically sound.

## Generative Variant Explorer

Instead of committing to a single AI guess, the **Generative Variant Explorer** evaluates multiple parametric and topological candidates in parallel across dedicated `@barocss/cad-worker` instances (`variantPool`):

- **Parallel comparison cards:** View 3D previews of candidate designs side by side without blocking the main UI thread.
- **Live parameter sliders:** Scrub exposed dimensions across variants and watch exact B-Rep volume, mass, and bounding boxes update in real time.
- **Requirement & DFM scoring:** Compare each candidate against active design brief constraints before promoting one to the active document.
- **Non-destructive promotion:** Accepting a variant writes a single undoable step into the feature history.

## Visual self-verification and 1-click repair

### Multimodal `query.render` loop

In the Browser AI Runner, the agent does not stop after calling a modeling tool:

1. After authoring or modifying geometry, the agent invokes `query.render` to capture multi-angle visual views of the evaluated B-Rep solid.
2. The multimodal model inspects those renders alongside exact kernel telemetry (mass properties, bounds, interference, and requirement checks) to catch misplaced holes, inverted extrusions, or unintended intersections before presenting a proposal.

### Design Health Pill & 3D error callout

When a parametric edit invalidates a downstream feature (for example, an oversized fillet radius or a missing face reference):

- The **Design Health** status pill in the top bar highlights the exact failure count and diagnostic category.
- Clicking an issue focuses a **3D error callout** directly on the affected face or edge in the viewport.
- Choose **1-click repair** to apply a deterministic fix (such as clamping a radius to geometric bounds) or hand the structured `KernelDiagnostic` payload straight to the AI Copilot for a guided proposal.

See [AI Copilot & Spatial Pin](/agent/), [Proposals and autonomy](/agent/proposals), and [583 Refusal Codes](/reference/refusals).
