# `@barocss/plugin-ai-diff`

Official BaroCSS CAD SPI v3 (`CadPluginV3`) extension package providing:

- **Differentiable B-Rep (`@barocss/plugin-ai-diff/differentiable`)**: Forward-mode dual-number automatic differentiation (`evaluateWithGradients`) and gradient-guided parametric CAD optimization (`optimizeParametricCadWithGradients`).
- **AI Copilot B-Rep Compiler (`@barocss/plugin-ai-diff/copilot`)**: Feature-DAG to B-Rep compiler (`compileCopilotGraphToBrep`) with `checkBrep()` auto-recovery and the 30-prompt mechanical benchmark (`runCopilot30PromptBenchmark`).
- **Profile Similarity Search (`@barocss/plugin-ai-diff/similarity`)**: Translation/rotation/scale-invariant 2D profile descriptor indexing & similarity retrieval (`buildProfileSimilarityIndex`, `queryProfileSimilarity`).
- **Unified SPI v3 Manifest (`@barocss/plugin-ai-diff/plugin`)**: `aiDiffPlugin` (`id: 'barocss.plugin.ai-diff'`) ready for `CadPluginHostV3` registration.
