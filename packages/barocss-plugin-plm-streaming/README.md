# `@barocss/plugin-plm-streaming`

Official BaroCSS CAD **SPI v3** vertical plugin (`barocss.plugin.plm-streaming`) for **CAD-native PLM revision DAGs, EBOM/MBOM cost & mass rollups, Engineering Change Order (ECO) release gates**, and **10,000+ part SAH-BVH Hierarchical Level-of-Detail (HLOD) out-of-core assembly streaming**.

---

## 1. Overview & Architecture

`@barocss/plugin-plm-streaming` delivers enterprise product-lifecycle management and massive-assembly streaming cleanly above `@barocss/cad` (`pnpm check:microkernel === 0`, zero upward imports from Layer 0).

1. **CAD-Native PLM Vault, BOM Rollup & ECO Release Gates (`./plm`)** — Manages `WIP -> IN_REVIEW -> RELEASED -> OBSOLETE` revision lifecycles (`PlmVault`) with immutable released states, reverse where-used impact analysis (drawings, assembly mates, CAE simulations), indented EBOM vs flattened MBOM mass/cost/sheet-area/harness-length rollups, RFC 4180 CSV & untruncated ERP JSON export, and multi-criteria ECO release gating (`brepValid`, `dfmCriticalCount === 0`, `assemblyInterferenceCount === 0`, required approver quorum).
2. **10,000+ Part SAH-BVH HLOD & Out-of-Core Streaming (`./streaming`)** — Builds Surface Area Heuristic (SAH) bounding-volume hierarchies with precomputed HLOD cluster proxies (`buildAssemblyHlodTree`), evaluates view-frustum + sub-pixel + screen-space geometric-error LOD selection and instanced draw batching (`evaluateAssemblyStreamingFrame`), manages memory-budgeted LRU chunk residency (`AssemblyStreamingCache`), persists chunks in memory or browser Origin Private File System (`MemoryOutOfCoreChunkStore`, `OpfsOutOfCoreChunkStore` with collision-free reversible key encoding), and lazily loads/pins exact B-Reps on demand (`LazyExactBrepLoader`).

```mermaid
flowchart LR
  Rev["PlmVault Revisions (WIP -> IN_REVIEW -> RELEASED)"] --> BOM["computeRollupBom (Indented EBOM + Flattened MBOM)"]
  Rev --> ECO["analyzeEcoImpact -> evaluateEcoReleaseGate -> releaseEcoPackage"]
  BOM --> Export["exportBomToCsv (RFC 4180) & exportBomToErpJson"]
  Parts["10k+ StreamingInstanceSpec"] --> SAH["buildAssemblyHlodTree (SAH-BVH + HLOD Proxies)"]
  SAH --> Frame["evaluateAssemblyStreamingFrame (Frustum + LOD + Instanced Batches)"]
  Frame --> Cache["AssemblyStreamingCache + OpfsOutOfCoreChunkStore + LazyExactBrepLoader"]
```

---

## 2. Installation & Requirements

- **Runtime**: Node.js `>= 22.19.0`, modern browsers (with optional OPFS `navigator.storage.getDirectory()`), or Web Workers (pure ESM, `"type": "module"`, `"sideEffects": false`).
- **Peer / Workspace Dependency**: `@barocss/cad` (`0.5.33`).
- **License**: MIT.

### Install from GitHub Release Tarballs

```json
{
  "dependencies": {
    "@barocss/cad": "https://github.com/barocss/cad/releases/download/v0.5.33/barocss-cad-0.5.33.tgz",
    "@barocss/plugin-plm-streaming": "https://github.com/barocss/cad/releases/download/v0.5.33/barocss-plugin-plm-streaming-0.5.33.tgz"
  }
}
```

### Subpath Exports

| Import Path | Contents |
| :--- | :--- |
| `@barocss/plugin-plm-streaming` | Full barrel (PLM Revision Vault + BOM/ECO + SAH-BVH HLOD Assembly Streaming + SPI v3 manifest) |
| `@barocss/plugin-plm-streaming/plm` | `PlmVault`, `evaluateEcoReleaseGate`, `exportBomToCsv`, `exportBomToErpJson`, `runPlm500PartEcoBenchmark` |
| `@barocss/plugin-plm-streaming/streaming` | `buildAssemblyHlodTree`, `evaluateAssemblyStreamingFrame`, `AssemblyStreamingCache`, `raycastAssemblyHlod`, `queryAssemblyBox`, `MemoryOutOfCoreChunkStore`, `OpfsOutOfCoreChunkStore`, `LazyExactBrepLoader`, `benchmarkOutOfCoreAssembly10k` |
| `@barocss/plugin-plm-streaming/plugin` | `plmStreamingPlugin`, `createPlmStreamingPlugin`, `PLM_STREAMING_PLUGIN_ID`, `PLM_STREAMING_ACTION_IDS`, `PLM_STREAMING_VIEW_IDS` |

---

## 3. Quick Start (Runnable TypeScript Examples)

### Example 1: PLM Revision Lifecycle, EBOM/MBOM Rollup & Gated ECO Release

```ts
import {
  PlmVault,
  exportBomToCsv,
  exportBomToErpJson,
} from '@barocss/plugin-plm-streaming/plm';

const vault = new PlmVault();

vault.addRevision({
  partId: 'BRKT-100',
  revision: 'A',
  name: 'Motor Mount Bracket',
  unitMassG: 145,
  unitCostUsd: 8.5,
  processCategory: 'cnc',
  linkedDrawingIds: ['DWG-100'],
  state: 'RELEASED',
  children: [],
  requiredApprovals: 1,
  approvers: ['lead.mech'],
});

vault.addRevision({
  partId: 'ASM-001',
  revision: 'A',
  name: 'Actuator Top Assembly',
  unitMassG: 40,
  unitCostUsd: 3.0,
  processCategory: 'assembly',
  state: 'RELEASED',
  children: [{ partId: 'BRKT-100', revision: 'A', qty: 2 }],
  requiredApprovals: 1,
  approvers: ['lead.mech'],
});

// Author lightened Revision B of BRKT-100 and route through ECO review
vault.addRevision({
  partId: 'BRKT-100',
  revision: 'B',
  parentRevision: 'A',
  name: 'Motor Mount Bracket (Pocketed)',
  unitMassG: 112,
  unitCostUsd: 7.9,
  processCategory: 'cnc',
  children: [],
  requiredApprovals: 2,
});
vault.submitForReview('BRKT-100', 'B');
vault.approve('BRKT-100', 'B', 'lead.mech');
vault.approve('BRKT-100', 'B', 'qa.signoff');

const impact = vault.analyzeEcoImpact('ECO-204', 'BRKT-100', 'A', 'B', 'ASM-001', 'A');
const pkg = vault.releaseEcoPackage(impact, {
  brepValid: true,
  dfmCriticalCount: 0,
  assemblyInterferenceCount: 0,
  approversSigned: ['lead.mech', 'qa.signoff'],
  requiredApprovals: 2,
});

const rollup = vault.computeRollupBom('ASM-001', 'A');
console.log(pkg.packageHash, exportBomToCsv(rollup), exportBomToErpJson(rollup));
```

### Example 2: 10,000-Instance SAH-BVH HLOD Frame Culling & Raycasting

```ts
import {
  buildAssemblyHlodTree,
  evaluateAssemblyStreamingFrame,
  AssemblyStreamingCache,
  raycastAssemblyHlod,
} from '@barocss/plugin-plm-streaming/streaming';

const definitions = [
  { definitionId: 'M6-HEX-BOLT', lod0Triangles: 640, lod0Bytes: 32_768 },
  { definitionId: 'FRAME-STRUT', lod0Triangles: 1_200, lod0Bytes: 65_536 },
];

const instances = Array.from({ length: 2_000 }, (_, i) => {
  const x = (i % 50) * 30;
  const y = Math.floor(i / 50) * 30;
  return {
    instanceId: `inst_${i}`,
    definitionId: i % 4 === 0 ? 'FRAME-STRUT' : 'M6-HEX-BOLT',
    bounds: [x, y, 0, x + 18, y + 18, 25] as const,
  };
});

const tree = buildAssemblyHlodTree(definitions, instances, {
  maxLeafSize: 8,
  sahBins: 12,
});

const frame = evaluateAssemblyStreamingFrame(
  tree,
  { eye: [-200, -200, 450], target: [600, 500, 0], fovYDeg: 45, viewportHeightPx: 1080 },
  { hlodPixelErrorThreshold: 3.5, minInstancePixels: 1.5, maxFrameTriangles: 250_000 },
);

const cache = new AssemblyStreamingCache({ memoryBudgetBytes: 64 * 1024 * 1024, maxRequestsPerFrame: 16 });
const stepPlan = cache.planStreamingStep(frame);
const hits = raycastAssemblyHlod(tree, [-200, -200, 450], [0.65, 0.58, -0.49]);

console.log(frame.stats, stepPlan.requestsToLoad.length, hits[0]?.instanceId);
```

### Example 3: Budget-Safe Lazy Exact B-Rep Loading from Out-of-Core Chunk Store

```ts
import {
  AssemblyStreamingCache,
  MemoryOutOfCoreChunkStore,
  LazyExactBrepLoader,
} from '@barocss/plugin-plm-streaming/streaming';

const store = new MemoryOutOfCoreChunkStore();
const cache = new AssemblyStreamingCache({ memoryBudgetBytes: 16 * 1024 * 1024 });

const key = AssemblyStreamingCache.chunkKey('FRAME-STRUT', 0);
await store.putChunk(key, new TextEncoder().encode(JSON.stringify({ id: 'FRAME-STRUT', exact: true })));

const loader = new LazyExactBrepLoader(store, cache, (bytes) =>
  JSON.parse(new TextDecoder().decode(bytes)) as { id: string; exact: boolean },
);

const loaded = await loader.loadExact('FRAME-STRUT');
console.log(loaded?.data, cache.getStats().pinnedDefinitionCount); // 1 (pinned only after commit succeeds)
loader.releaseExact('FRAME-STRUT');
```

---

## 4. Complete Public API Reference

### 4.1 PLM Revision Graph, BOM & ECO Release Gates (`./plm`)

| Class / Function | Signature & Parameters | Valid Domain & Behavior | Returns |
| :--- | :--- | :--- | :--- |
| `PlmVault.addRevision(rev)` | `partId`, `revision`, `name`, `unitMassG` (`g`), `unitCostUsd?` (`USD`), `processCategory?`, `sheetCutAreaMM2?`, `harnessLengthMM?`, `children: PlmBomChildRef[]`, `requiredApprovals` | `unitMassG, unitCostUsd, sheetCutAreaMM2, harnessLengthMM >= 0` (finite); `qty > 0` (finite); `requiredApprovals >= 0` (finite integer); `WIP` revisions may be updated in-place (pruning stale parent edges), whereas `RELEASED` / `OBSOLETE` revisions are strictly immutable | `PlmPartRevision` |
| `PlmVault.submitForReview(partId, revision)` | Transitions `WIP -> IN_REVIEW` | Refuses if revision does not exist or is not in `'WIP'` | `PlmPartRevision` |
| `PlmVault.approve(partId, revision, approver)` | Records unique non-empty `approver` on `'WIP'` or `'IN_REVIEW'` revision | Refuses empty `approver` or immutable `'RELEASED'`/`'OBSOLETE'` state | `PlmPartRevision` |
| `PlmVault.computeIndentedBom(rootPartId, rootRevision)` | Traverses multi-level BOM DAG with cycle detection | Separates direct `qty` from cumulative `extendedQty` | `{ lines: IndentedBomLine[], totalMassG: number }` |
| `PlmVault.computeRollupBom(rootPartId, rootRevision)` | Full engineering + manufacturing rollup | Aggregates `indentedEbom`, `flattenedMbom`, `costByProcessUsd`, `totalSheetAreaMM2`, `totalHarnessLengthMM` | `RollupBomReport` |
| `PlmVault.whereUsedImpact(targetPartId)` | Reverse DAG traversal across active revisions | Collects `directParents`, `affectedTopAssemblies`, `affectedDrawingIds`, `affectedMateIds`, `affectedSimIds` | `WhereUsedImpactReport` |
| `PlmVault.analyzeEcoImpact(ecoId, targetPartId, fromRev, toRev, topAsmId, topAsmRev)` | Quantifies mass & cost delta across top assembly | Computes exact `totalUsageInTopQty` (`0` when unused in top assembly) and 3-tier `viewportHighlights` | `EcoImpactAnalysis` |
| `evaluateEcoReleaseGate(checks)` | `EcoGateChecks` (`brepValid`, `dfmCriticalCount`, `assemblyInterferenceCount`, `approversSigned`, `requiredApprovals`) | Passes iff `brepValid === true`, `dfmCriticalCount === 0`, `assemblyInterferenceCount === 0`, and unique approvers `>= requiredApprovals` | `EcoGateVerdict` (`passed`, `blockingReasons`) |
| `PlmVault.releaseEcoPackage(impact, gateChecks)` | Atomic ECO sign-off | Refuses if gate fails; marks `toRevision` `'RELEASED'`, `fromRevision` `'OBSOLETE'`, and emits deterministic content hash + BOM CSV/JSON | `EcoReleasePackage` |
| `exportBomToCsv(report)` | `report: RollupBomReport` | RFC 4180 CSV escaping embedded quotes (`"` -> `""`), commas, and newlines | `string` |
| `exportBomToErpJson(report, options?)` | `options?: { maxItems?: number }` | Serializes **all** `flattenedMbom` items by default; optional `maxItems >= 0` emits `{ truncated: boolean, totalItemCount: number }` | `string` (formatted JSON) |
| `runPlm500PartEcoBenchmark()` | Deterministic 500-part multi-level assembly qualification benchmark | Verifies where-used query, BOM rollup, blocked gate refusal, and ECO release package timing | `Plm500PartBenchmarkResult` |

### 4.2 SAH-BVH HLOD & Out-of-Core Assembly Streaming (`./streaming`)

| Function / Class | Key Options & Units | Defaults & Valid Bounds | Returns |
| :--- | :--- | :--- | :--- |
| `buildAssemblyHlodTree(definitions, instances, options?)` | `maxLeafSize?`, `sahBins?`, `hlodSimplificationRatio?` | `maxLeafSize = 8` (positive safe integer); `sahBins = 12` (clamped `[2, 64]`); `hlodSimplificationRatio = 0.08` (`(0, 1]`); finite `[minX..maxZ]` AABBs with `min <= max` | `AssemblyHlodTree` |
| `evaluateAssemblyStreamingFrame(tree, camera, options?)` | `camera: StreamingCameraState`, `options?: StreamingFrameOptions` | Distinct finite `eye` & `target`; non-zero `up` (default `[0,0,1]`); `fovYDeg = 45` (`(0, 180)`); `aspect = 16/9` (`> 0`); `0 < near < far`; `viewportHeightPx = 1080` (`> 0`); `hlodPixelErrorThreshold = 3.5` (`> 0`); `minInstancePixels = 1.5` (`>= 0`); `lodPixelThresholds = [140, 48, 14]`; optional `maxFrameTriangles > 0` | `StreamingFrameResult` (`visibleInstances`, `hlodClusters`, `drawBatches`, `stats`) |
| `AssemblyStreamingCache` | `memoryBudgetBytes = 268_435_456` (`256 MiB`, nonnegative safe integer), `maxRequestsPerFrame = 16` (positive safe integer) | LRU eviction skipping pinned definitions; `planStreamingStep(frame)` schedules priority-sorted chunk loads and coarser LOD fallbacks | `StreamingStepPlan` / `StreamingCacheStats` |
| `raycastAssemblyHlod(tree, origin, direction, maxDistanceMM?)` | `origin: StreamVec3`, `direction: StreamVec3`, `maxDistanceMM = Infinity` | Finite `origin`, non-zero finite `direction`, `maxDistanceMM >= 0` | `readonly AssemblyRaycastHit[]` (sorted by `tEnter`) |
| `queryAssemblyBox(tree, queryBox)` | `queryBox: StreamAabb3` (`mm`) | Finite 6-tuple AABB with `min <= max` | `readonly number[]` (matching instance indices) |
| `MemoryOutOfCoreChunkStore` / `OpfsOutOfCoreChunkStore` | `putChunk`, `getChunk`, `hasChunk`, `deleteChunk`, `listKeys` | `OpfsOutOfCoreChunkStore` uses reversible percent-hex filename encoding so `part_1@L0` and `part_1_L0` never collide and `listKeys()` round-trips losslessly | `Promise<...>` |
| `LazyExactBrepLoader<T>` | `(store, cache, decode)` -> `loadExact(definitionId)`, `releaseExact(definitionId)` | Pins `definitionId` in `cache` **only after** `commitLoadedChunk` succeeds (`hasChunk` verified), preventing pin leaks when chunk exceeds `memoryBudgetBytes` | `Promise<LazyExactBrepEntry<T> \| null>` |
| `benchmarkOutOfCoreAssembly10k(instanceCount?, definitionCount?)` | `instanceCount = 10_000`, `definitionCount = 40` | End-to-end 10k-instance SAH-BVH build, frame evaluation, and lazy exact B-Rep streaming benchmark | `Promise<{ buildTreeMs, frameEvalMs, drawCallCount, triangleReductionRatio, ... }>` |

---

## 5. Error Handling, Refusal Codes & Safety Limits

| Error Type | Trigger Condition | Recovery Guidance |
| :--- | :--- | :--- |
| `RangeError` (PLM numeric / state domain) | Negative or non-finite `unitMassG`, `unitCostUsd`, `sheetCutAreaMM2`, `harnessLengthMM`, `requiredApprovals`, `maxItems`, or `qty <= 0`; empty `approver`; invalid `PlmLifecycleState` | Pass non-negative finite numbers, positive child `qty`, and non-empty approver IDs. |
| `Error` (PLM immutability / DAG integrity) | Overwriting a `'RELEASED'` or `'OBSOLETE'` revision, cyclic BOM reference (`A -> B -> A`), missing BOM child revision, invalid lifecycle transition, or calling `releaseEcoPackage` when `evaluateEcoReleaseGate` has blocking reasons | Branch a new revision string (e.g., `'B'`) instead of mutating released revisions, break BOM cycles, and clear all DFM/interference/approval gate blockers before ECO release. |
| `RangeError` (HLOD / Camera / Cache guards) | Inverted or non-finite AABB (`min > max`), coincident `camera.eye` and `camera.target`, zero `camera.up`, `fovYDeg` outside `(0, 180)`, `far <= near`, non-integer or negative `memoryBudgetBytes`, or `maxRequestsPerFrame < 1` | Validate camera frustum parameters (`0 < near < far`, `eye !== target`) and pass safe integer byte/request budgets. |
| `Error('OPFS is not available in this runtime')` | Calling `OpfsOutOfCoreChunkStore` in a Node.js or non-OPFS context without `navigator.storage.getDirectory` | Use `MemoryOutOfCoreChunkStore` in headless Node.js / SSR tests and `OpfsOutOfCoreChunkStore` in browser/Web Worker runtimes. |

---

## 6. SPI v3 & Studio Integration

```ts
import { CadPluginHostV3 } from '@barocss/cad/plugin';
import {
  plmStreamingPlugin,
  PLM_STREAMING_PLUGIN_ID,
  PLM_STREAMING_ACTION_IDS,
  PLM_STREAMING_VIEW_IDS,
} from '@barocss/plugin-plm-streaming/plugin';

const host = new CadPluginHostV3();
host.register(plmStreamingPlugin);

console.log(PLM_STREAMING_PLUGIN_ID); // 'barocss.plugin.plm-streaming'
console.log(PLM_STREAMING_ACTION_IDS); // ecoImpactAnalysis, hlodDiagnostics
console.log(PLM_STREAMING_VIEW_IDS); // revisionVault, hlodMonitor
```

- **Declared Permissions**: `['brep:read', 'catalog:read']`.
- **Contributed Actions**: `barocss.plm.eco-impact-analysis`, `barocss.streaming.hlod-diagnostics`.
- **Contributed Views**: `barocss.plm.revision-vault-view` (`dock`), `barocss.streaming.hlod-monitor-view` (`inspector`).

---

## 7. Geometry Invariants & Verification

1. **Immutable Released PLM Lineage**: Once a `PlmPartRevision` reaches `'RELEASED'` or `'OBSOLETE'`, `addRevision`, `submitForReview`, and `approve` refuse mutation; overwriting a `'WIP'` draft cleanly prunes stale `reverseParentIndex` edges so `whereUsedImpact` never reports phantom parents.
2. **Untruncated ERP Serialization & RFC 4180 CSV**: `exportBomToErpJson` serializes 100% of `flattenedMbom` lines by default and explicitly tags `truncated` + `totalItemCount` when `maxItems` is requested.
3. **Collision-Free OPFS Key Round-Tripping & Leak-Free Pinning**: `OpfsOutOfCoreChunkStore` bijectively encodes special characters (`@`, `/`, `:`, `%`) so `listKeys()` returns exact logical chunk keys, and `LazyExactBrepLoader.loadExact` never leaks pinned definitions or unbounded `residentExact` entries when `memoryBudgetBytes` rejects an oversized chunk.

### Verification Commands

```bash
pnpm --filter @barocss/plugin-plm-streaming build:library
pnpm --filter @barocss/plugin-plm-streaming type-check
pnpm --filter @barocss/plugin-plm-streaming lint
pnpm --filter @barocss/plugin-plm-streaming test
```
