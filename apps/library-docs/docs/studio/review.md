# BaroCSS Review

**BaroCSS Review** is the standalone read-only review application for inspecting CAD designs and approval bundles in any browser. Share `.bcad` documents so teammates, mechanical leads, and manufacturing partners can review geometry, compare proposals, and verify specifications without altering source files.

## Try BaroCSS Review

Launch the live interactive sample below or open BaroCSS Review in a dedicated tab:

<ReviewEmbed poster="/shots/studio/review/barocss-review-app.jpg" />

![BaroCSS Review read-only application displaying mounting-plate-review.bcad in interactive 2D HLR mode with Iso/Front/Top/Right/4-View controls, Proposals diff cards, Evidence status, Quick-Fit sliders, and Open in Studio handoff](/shots/studio/review/barocss-review-app.jpg)

On browsers without WebGPU (such as Firefox, Safari, or remote workstations), BaroCSS Review automatically renders an interactive 2D hidden-line projection (`Iso`, `Front`, `Top`, `Right`, and `4-View`) so proposal diffs, specification checks, and Quick-Fit previews stay fully functional.

## What reviewers can inspect

- **3D & 2D geometry viewport:** Orbit, section, measure point-to-point distances, toggle visibility, and inspect multi-body `.bcad` documents, STEP/IGES assemblies, and saved review views.
- **Proposal Before/After Diff Inspector:** Toggle between baseline and proposed geometry, inspect exact volume, mass, and bounding-box deltas, review omitted features, and verify revision provenance.
- **Interactive 2D Engineering Drawing Panel:** Inspect exact hidden-line-removed orthographic drawings alongside the 3D view. Clicking projected edges or faces cross-highlights matching geometry in the inspector.
- **Approval Evidence & Requirements:** Review live pass/fail engineering checks, design requirements, and manufacturing notes attached to the bundle.
- **Non-mutating Quick-Fit preview:** Test parameter adjustments interactively in read-only mode to verify clearances or fit before requesting edits.
- **Open in Studio handoff:** Jump straight into [CAD Studio](/studio/) with the reviewed `.bcad` document whenever design edits are needed.

## For developers

Want to embed BaroCSS Review inside an internal portal or build a custom review UI? See [Embedding & Self-Hosting](/guide/embedding) and the [Embeddable React SDK](/packages/cad-react/sdk).
