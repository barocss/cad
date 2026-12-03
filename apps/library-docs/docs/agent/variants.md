# Generative Variant Explorer and Visual Self-Verification

BaroCSS CAD combines parallel background evaluation with closed-loop visual inspection so AI-assisted edits stay fast, comparable, and geometrically sound.

## Generative Variant Explorer

Instead of committing to a single AI guess, the **Generative Variant Explorer** evaluates multiple parametric and topological candidates in parallel without blocking your viewport:

- **Parallel comparison cards:** View 3D previews of candidate designs side by side while continuing to orbit or inspect.
- **Live parameter sliders:** Scrub exposed dimensions across variants and watch exact volume, mass, and bounding boxes update in real time.
- **Requirement & DFM scoring:** Compare each candidate against active design brief constraints before promoting one to the active document.
- **Non-destructive promotion:** Accepting a variant writes a single undoable step into the feature history.

## Visual self-verification and 1-click repair

### Multi-angle visual inspection loop

In the Browser AI Runner, the agent does not stop after making a modeling edit:

1. After authoring or modifying geometry, the agent captures multi-angle visual views of the evaluated 3D solid.
2. The multimodal model inspects those views alongside exact mass properties, bounds, interference, and requirement checks to catch misplaced holes, inverted extrusions, or unintended intersections before presenting a proposal.

### Design Health & 3D error callout

When a parametric edit invalidates a downstream feature (for example, an oversized fillet radius or a missing face reference):

- The **Design Health** indicator in the top bar highlights the exact failure count and diagnostic category.
- Clicking an issue focuses a **3D error callout** directly on the affected face or edge in the viewport.
- Choose **1-click repair** to apply a deterministic fix (such as clamping a radius to geometric bounds) or send the structured diagnostic straight to the AI Copilot for a guided proposal.

See [AI Copilot & Spatial Pin](/agent/), [Proposals and autonomy](/agent/proposals), and [Refusal Codes](/reference/refusals).
