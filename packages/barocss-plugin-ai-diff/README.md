# `@barocss/plugin-ai-diff`

Official BaroCSS CAD **SPI v3** vertical plugin (`barocss.plugin.ai-diff`) for **analytic dual-number differentiable B-Rep Jacobians & gradient-guided parametric optimization**, **AI Copilot feature-DAG B-Rep compilation with automatic DFM recovery**, and **SO(2)-invariant 2D profile similarity indexing & search**.

---

## 1. Overview & Architecture

`@barocss/plugin-ai-diff` isolates differentiable CAD optimization, AI copilot feature compilation, and geometric profile similarity retrieval cleanly on top of `@barocss/cad` (`pnpm check:microkernel === 0`, strictly one-way dependency).

1. **Differentiable B-Rep Jacobians & Gradient Optimizer (`./differentiable`)** — Propagates exact forward-mode dual numbers (`DualScalar`, `DualVec3`) through parametric expressions, sketch constraints (`equal`, `ratio`, `expression`), and 3D features (`extrude` including tapered polygon draft, `revolve` including exact trapezoid frustum centroids, `fillet`, `shell`, `hole` with counterbore), computing exact $\partial V / \partial p$, $\partial m / \partial p$, $\partial A / \partial p$, $\partial \text{CoM} / \partial p$, face point/normal Jacobians, and clearance gradients (`evaluateWithGradients`), and optimizing dimensions under box bounds via projected Barzilai-Borwein / Armijo gradient descent (`optimizeParametricCadWithGradients`).
2. **AI Copilot B-Rep Compiler & 30-Prompt Benchmark (`./copilot`)** — Compiles synthesized `CopilotFeatureGraph` descriptors into strict watertight 3D B-Rep solids (`compileCopilotGraphToBrep`) with closed-loop DFM margin recovery (clamping oversized bores/bolt-circle chords so walls never break out), paired with the 30-prompt mechanical parts qualification suite (`runCopilot30PromptBenchmark`, `STANDARD_MECHANICAL_30_PROMPTS`).
3. **Chirality-Aware 2D Profile Similarity Search (`./similarity`)** — Indexes closed 2D line/arc profiles with holes (`buildProfileSimilarityIndex`) using Fourier harmonic coarse descriptors and multi-candidate SO(2) rotational + mirror alignment (`queryProfileSimilarity`), accurately matching symmetric outer contours with eccentric holes while rejecting nested holes and reporting Hausdorff geometric diffs.

```mermaid
flowchart LR
  Model["DifferentiableCadModel (Params + Constraints + Features)"] --> Dual["evaluateWithGradients (Exact Dual-Number Jacobians)"]
  Dual --> Opt["optimizeParametricCadWithGradients (Projected BB + Armijo)"]
  Prompt["Natural-Language Prompt / CopilotFeatureGraph"] --> Compile["compileCopilotGraphToBrep + checkBrep() Auto-Recovery"]
  Corpus["2D Sketch Profile Corpus (Outer + Holes)"] --> Index["buildProfileSimilarityIndex (Harmonics + Canonical Loops)"]
  Index --> Query["queryProfileSimilarity (SO(2) Alignment + Hausdorff Verification)"]
```

---

## 2. Installation & Requirements

- **Runtime**: Node.js `>= 22.19.0`, modern browsers, or Web Workers (pure ESM, `"type": "module"`, `"sideEffects": false`).
- **Peer / Workspace Dependency**: `@barocss/cad` (`0.5.52`).
- **License**: MIT.

### Install from GitHub Release Tarballs

```json
{
  "dependencies": {
    "@barocss/cad": "https://github.com/barocss/cad/releases/download/v0.5.52/barocss-cad-0.5.52.tgz",
    "@barocss/plugin-ai-diff": "https://github.com/barocss/cad/releases/download/v0.5.52/barocss-plugin-ai-diff-0.5.52.tgz"
  }
}
```

### Subpath Exports

| Import Path | Contents |
| :--- | :--- |
| `@barocss/plugin-ai-diff` | Full barrel (Differentiable B-Rep + AI Copilot B-Rep Compiler + Profile Similarity + SPI v3 manifest) |
| `@barocss/plugin-ai-diff/differentiable` | `createDualScalar`, `dualAdd`, `dualSub`, `dualMul`, `dualDiv`, `dualSqrt`, `dualSin`, `dualCos`, `evaluateWithGradients`, `optimizeParametricCadWithGradients` |
| `@barocss/plugin-ai-diff/copilot` | `compileCopilotGraphToBrep`, `runCopilot30PromptBenchmark`, `STANDARD_MECHANICAL_30_PROMPTS` |
| `@barocss/plugin-ai-diff/similarity` | `buildProfileSimilarityIndex`, `queryProfileSimilarity`, `PROFILE_SIMILARITY_DESCRIPTOR_VERSION`, `PROFILE_SIMILARITY_MANUFACTURING_NOTICE` |
| `@barocss/plugin-ai-diff/plugin` | `aiDiffPlugin`, `createAiDiffPlugin`, `AI_DIFF_PLUGIN_ID`, `AI_DIFF_ACTION_IDS`, `AI_DIFF_VIEW_IDS` |

---

## 3. Quick Start (Runnable TypeScript Examples)

### Example 1: Exact B-Rep Mass/Clearance Gradients & Constrained Optimization

```ts
import {
  evaluateWithGradients,
  optimizeParametricCadWithGradients,
  type DifferentiableCadModel,
} from '@barocss/plugin-ai-diff/differentiable';

const bracketModel: DifferentiableCadModel = {
  densityKgPerM3: 2700, // Aluminum 6061
  parameters: [
    { name: 'W', value: 60, min: 35, max: 100, unit: 'mm' },
    { name: 'H', value: 15, min: 6, max: 30, unit: 'mm' },
    { name: 'holeDia', value: 10, min: 4, max: 20, unit: 'mm' },
  ],
  constraints: [
    { kind: 'ratio', target: 'D', source: 'W', factor: 0.6 },
  ],
  features: [
    {
      kind: 'extrude',
      id: 'base',
      profile: { kind: 'rectangle', width: 'W', depth: 'D' },
      height: 'H',
      operation: 'add',
    },
    {
      kind: 'hole',
      id: 'mount_bore',
      diameter: 'holeDia',
      depth: 'H',
      center: [0, 0, 0],
    },
  ],
  clearanceProbes: [
    {
      id: 'bore_to_right_wall',
      kind: 'hole-to-edge',
      holeFeatureId: 'mount_bore',
      edgeCoord: { op: 'mul', left: 0.5, right: 'W' },
      axis: 'x',
    },
  ],
};

const gradReport = evaluateWithGradients(bracketModel);
console.log('Initial dMass/dW (kg/mm):', gradReport.dMassDp.W);

const optimized = optimizeParametricCadWithGradients(
  bracketModel,
  {
    targetMassKg: 0.085,
    minClearanceMM: 12,
    clearancePenaltyWeight: 20,
  },
  { maxIterations: 25, tolerance: 1e-6, activeParameters: ['W', 'H', 'holeDia'] },
);

console.log({
  converged: optimized.converged,
  optimalParams: optimized.optimalParams,
  finalMassKg: optimized.evaluation.massKg,
});
```

### Example 2: AI Copilot Prompt Synthesis -> Watertight B-Rep Compilation

```ts
import { synthesizeParametricGraph } from '@barocss/cad';
import {
  compileCopilotGraphToBrep,
  runCopilot30PromptBenchmark,
} from '@barocss/plugin-ai-diff/copilot';

const graph = synthesizeParametricGraph(
  '90x60x18 mm Al-6061 CNC mounting plate with 6x M5 holes and R2 mm fillet',
);
const compiled = compileCopilotGraphToBrep(graph);

console.log({
  valid: compiled.check.valid, // true
  faceCount: compiled.faceCount,
  holeCountBuilt: compiled.holeCountBuilt,
  recoveryNotes: compiled.recoveryNotes,
});

const bench = runCopilot30PromptBenchmark();
console.log(`30-Prompt Qualification: ${bench.firstPassBrepValidRatePct}% valid, qualified=${bench.qualified}`);
```

### Example 3: SO(2) Rotation-Invariant 2D Profile Similarity Search

```ts
import {
  buildProfileSimilarityIndex,
  queryProfileSimilarity,
  type ProfileSimilarityInput,
} from '@barocss/plugin-ai-diff/similarity';

const makeFlange = (profileId: string, rot90: boolean): ProfileSimilarityInput => ({
  docId: 'catalog',
  profileId,
  name: profileId,
  sourceRevision: 'rev-1',
  units: 'mm',
  outer: [
    { kind: 'line', start: [-20, -20] },
    { kind: 'line', start: [20, -20] },
    { kind: 'line', start: [20, 20] },
    { kind: 'line', start: [-20, 20] },
  ],
  // Eccentric circular hole rotated by 90 degrees when rot90 = true
  holes: [[
    {
      kind: 'arc',
      start: rot90 ? [-6, 10] : [14, 0],
      end: rot90 ? [-14, 10] : [6, 0],
      center: rot90 ? [-10, 10] : [10, 0],
      direction: 'ccw',
    },
    {
      kind: 'arc',
      start: rot90 ? [-14, 10] : [6, 0],
      end: rot90 ? [-6, 10] : [14, 0],
      center: rot90 ? [-10, 10] : [10, 0],
      direction: 'ccw',
    },
  ]],
});

const index = buildProfileSimilarityIndex([makeFlange('flange_0deg', false)]);
const result = queryProfileSimilarity(index, makeFlange('query_90deg', true), {
  mode: 'original-size',
  threshold: 0.85,
});

console.log({
  status: result.status, // 'ok'
  topScore: result.matches[0]?.score, // ~1.0
  rotationDeg: result.matches[0]?.alignment.rotationDeg,
});
```

---

## 4. Complete Public API Reference

### 4.1 Differentiable B-Rep & Dual Algebra (`./differentiable`)

| Function | Parameters & Units | Defaults & Valid Domain Bounds | Returns |
| :--- | :--- | :--- | :--- |
| `createDualScalar(value, grad?)` | `value: number`, `grad?: Record<string, number>` | Finite `value`, optional partial derivative seed map | `DualScalar` |
| `dualAdd` / `dualSub` / `dualMul` / `dualDiv` / `dualSqrt` / `dualSin` / `dualCos` | `DualScalar` operands | Exact forward-mode chain rule (`dualDiv` refuses zero divisor; `dualSqrt` refuses negative argument; `pow(a, 0)` safely sets `dA = 0` without `0 * log(0)` `NaN`) | `DualScalar` |
| `evaluateWithGradients(model, paramOverrides?)` | `model: DifferentiableCadModel`, `paramOverrides?: Record<string, number>` | `densityKgPerM3 = 1000` (`> 0` finite); finite parameter values; positive geometric dimensions (`width`, `depth`, `height`, `radius`, `diameter`) | `DifferentiableBrepEvaluation` (`volumeMM3`, `dVolumeDp`, `massKg`, `dMassDp`, `surfaceAreaMM2`, `dSurfaceAreaDp`, `centerOfMassMM`, `dCenterOfMassDp`, `faces`, `clearances`, `featureBreakdown`) |
| `optimizeParametricCadWithGradients(model, objective, options?)` | `objective: DifferentiableOptimizationObjective`, `options?: DifferentiableOptimizationOptions` | `maxIterations = 9` (integer `[1, 1000]`); `tolerance = 1e-6` (finite `>= 0`); finite `p.value`; non-`NaN` `p.min <= p.max`; `>= 1` active parameter | `DifferentiableOptimizationResult` (`converged`, `iterations`, `initialLoss`, `finalLoss`, `optimalParams`, `evaluation`, `history`) |

### 4.2 AI Copilot B-Rep Compiler (`./copilot`)

| Function / Constant | Parameters & Units | Valid Bounds & Behavior | Returns |
| :--- | :--- | :--- | :--- |
| `compileCopilotGraphToBrep(graph)` | `graph: CopilotFeatureGraph` (`W`, `D`, `H` in `mm`, optional `bore`, `shell`, `hole-pattern`) | `W > 0`, `D > 0`, `H > 0` (finite, defaults `60 x 40 x 18 mm`); `bore.diameterMM`, `shell.thicknessMM`, `hole-pattern.count`, `hole-pattern.diameterMM` must be finite `>= 0` when numeric | `CopilotBrepCompilationResult` (`brep`, `check`, `recoveredGeometry`, `recoveryNotes`, `faceCount`, `holeCountBuilt`) |
| `runCopilot30PromptBenchmark(prompts?)` | `prompts = STANDARD_MECHANICAL_30_PROMPTS` | Synthesizes, DFM-checks, auto-repairs, and compiles all 30 standard EN/KO mechanical prompts | `Copilot30PromptBenchmarkReport` (`totalPrompts`, `firstPassBrepValidRatePct`, `dfmResolutionRatePct`, `qualified`) |
| `STANDARD_MECHANICAL_30_PROMPTS` | Frozen 30-prompt corpus | Covers CNC plates, flanges, bearing seats, O-ring housings, ABS enclosures, and brackets | `readonly string[]` |

### 4.3 2D Profile Similarity Index & Query (`./similarity`)

| Function / Constant | Parameters & Options | Defaults & Valid Bounds | Returns |
| :--- | :--- | :--- | :--- |
| `buildProfileSimilarityIndex(inputs)` | `inputs: readonly ProfileSimilarityInput[]` | Supports `'mm'` and `'in'` units; classifies invalid profiles into `index.excluded` (`MIN_AREA_MM2 = 1e-4`, rejects open/self-intersecting/nested-hole loops) without throwing | `ProfileSimilarityIndex` (`descriptorVersion`, `entries`, `excluded`, `metrics`) |
| `queryProfileSimilarity(index, query, options?)` | `mode?: 'original-size' \| 'shape-only'`, `threshold?: number`, `maxResults?: number`, `querySequence?: number`, `latestQuerySequence?: number`, `signal?: { aborted: boolean }` | `mode = 'original-size'`; `threshold = 0.75` (finite in `[0, 1]`); `maxResults = 10`; `querySequence = 0` (finite); supports stale-revision & stale-sequence cancellation | `ProfileSimilarityQueryResult` (`status`, `matches`, `rejectedCandidates`, `staleEntries`, `excludedEntries`, `metrics`) |

---

## 5. Error Handling, Refusal Codes & Safety Limits

| Error / Status Code | Thrown Class / Channel | Trigger Condition | Recovery Guidance |
| :--- | :--- | :--- | :--- |
| `INVALID_INPUT` (`[INVALID_INPUT] ...`) | `BarocssError` | `maxIterations` outside integer `[1, 1000]`, negative/non-finite `tolerance`, non-finite `p.value`, `NaN` or inverted `p.min > p.max`, zero active parameters, division by zero / negative `sqrt` in `DifferentiableExpr`, or non-positive feature dimensions | Keep `maxIterations` in `[1, 1000]`, ensure `p.min <= p.value <= p.max` stay strictly positive for physical lengths/radii, and select at least one active parameter. |
| `RangeError` (Copilot B-Rep compiler) | `RangeError` | Non-positive or non-finite stock dimensions `W`, `D`, `H`, or negative/non-finite `bore.diameterMM`, `shell.thicknessMM`, `hole-pattern.count`, `hole-pattern.diameterMM` | Ensure synthesized parameters are finite and positive before calling `compileCopilotGraphToBrep`. |
| `RangeError` (Similarity query options) | `RangeError` | `mode` not `'original-size' \| 'shape-only'`, `threshold` outside `[0, 1]` or `NaN`, or non-finite `querySequence` | Pass `'original-size'` or `'shape-only'` and a finite threshold in `[0, 1]`. |
| `ProfileSimilarityRejectionCode` | `excluded[].code` / `status: 'invalid-query'` | `'UNKNOWN_UNITS'`, `'UNSUPPORTED_GEOMETRY'`, `'OPEN_PROFILE'`, `'DEGENERATE_PROFILE'`, `'SELF_INTERSECTING'`, `'INVALID_HOLE'` (hole outside outer loop, overlapping sibling holes, or nested hole-in-hole) | Close open sketch loops, specify `'mm'` or `'in'`, and ensure holes lie disjointly inside the outer profile. |

---

## 6. SPI v3 & Studio Integration

```ts
import { CadPluginHostV3 } from '@barocss/cad/plugin';
import {
  aiDiffPlugin,
  AI_DIFF_PLUGIN_ID,
  AI_DIFF_ACTION_IDS,
  AI_DIFF_VIEW_IDS,
} from '@barocss/plugin-ai-diff/plugin';

const host = new CadPluginHostV3();
host.register(aiDiffPlugin);

console.log(AI_DIFF_PLUGIN_ID); // 'barocss.plugin.ai-diff'
console.log(AI_DIFF_ACTION_IDS); // differentiableOptimize, copilotCompileBrep, profileSimilaritySearch
console.log(AI_DIFF_VIEW_IDS); // differentiableLab, copilotBench, similaritySearch
```

- **Declared Permissions**: `['brep:read', 'catalog:read', 'dfm:evaluate']`.
- **Contributed Actions**: `barocss.ai-diff.differentiable-optimize`, `barocss.ai-diff.copilot-compile-brep`, `barocss.ai-diff.profile-similarity-search`.
- **Contributed Views**: `barocss.ai-diff.differentiable-view` (`dock`), `barocss.ai-diff.copilot-view` (`dock`), `barocss.ai-diff.similarity-view` (`inspector`).

---

## 7. Geometry Invariants & Verification

1. **Finite-Difference Verified Analytic Jacobians**: Forward-mode dual derivatives (`dVolumeDp`, `dSurfaceAreaDp`, `dCenterOfMassDp`, `dClearanceDp`) match central finite differences to `< 1e-6`, including tapered polygon extrusions (`draftAngleDeg`) and exact trapezoid frustum sector centroids (`0.5 * (r0^3 + r0^2*r1 + r0*r1^2 + r1^3) / (r0^2 + r0*r1 + r1^2) * radialFactor`).
2. **100% First-Pass Watertight Copilot Solids**: `compileCopilotGraphToBrep` verifies every compiled solid with `checkBrep(brep)` (`check.valid === true`), recording any automatic bore/bolt-circle margin adjustments transparently in `recoveryNotes`.
3. **Symmetry-Aware SO(2) Alignment & Nested-Hole Rejection**: `queryProfileSimilarity` retains top-K outer-contour symmetry minima and scores combined outer + hole Hausdorff alignment (solving $90^\circ / 180^\circ / 270^\circ$ square/circle symmetries with eccentric holes), and `buildProfileSimilarityIndex` rejects nested holes via mutual `pointInLoop` checks instead of double-subtracting hole area.
4. **Manufacturing Advisory Guardrail**: Every similarity query carries `PROFILE_SIMILARITY_MANUFACTURING_NOTICE` (`NOT_FOR_PRODUCTION`) so geometric candidate ranking is never mistaken for drawing/tolerance interchangeability certification.

### Verification Commands

```bash
pnpm --filter @barocss/plugin-ai-diff build:library
pnpm --filter @barocss/plugin-ai-diff type-check
pnpm --filter @barocss/plugin-ai-diff lint
pnpm --filter @barocss/plugin-ai-diff test
```
