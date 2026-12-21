# `@barocss/plugin-mold-plastics`

Official BaroCSS CAD **SPI v3** vertical plugin (`barocss.plugin.mold-plastics`) for **injection-mold cavity/core tooling split**, **DFM-validated plastic enclosure features**, and **general neutral-plane / 3D parting-line / pre-filleted wall draft**.

---

## 1. Overview & Architecture

`@barocss/plugin-mold-plastics` layers domain-specific injection-molding and plastic housing workflows cleanly on top of `@barocss/cad` and `@barocss/cad/plugin` (**SPI v3**). The dependency direction is strictly one-way (`@barocss/plugin-mold-plastics -> @barocss/cad`), verified in CI by `pnpm check:microkernel` (`0` upward imports from Layer 0).

Three cohesive engineering subsystems are provided under dedicated subpath entry points:

1. **Injection-Mold Tooling Split (`./mold`)** — Pull-direction draft classification (`cavity`, `core`, `vertical`, `straddle`, `undercut`), closed/non-planar parting-line extraction, planar and curved-host trimmed inner-loop shut-off patches, radiated or ruled parting skirts, and Boolean cavity/core/side-core slider block splitting with strict volume conservation.
2. **Plastic Enclosure DFM Feature Suite (`./plastics`)** — Parametric rib networks (`upToNext` curved/planar shell termination, draft, root fillets), screw and brass heat-set insert (`M2`–`M5`) mounting bosses with cruciform anti-sink gussets, cantilever and axisymmetric annular snap-fits with mating undercut catches, and perimeter interlock lip/groove steps.
3. **General Draft Engine (`./draft`)** — Re-exports the canonical single-source-of-truth draft engine (`analyzeDraftTangentChain`, `draftWallsNeutralPlane`, `draftFromPartingLine`, `draftPreFilletedWalls`) for G1 tangent-chain propagation, 3D non-planar parting-line / step draft with through-hole preservation, and automatic un-fillet -> draft -> G1/G2 re-fillet workflows.

```mermaid
flowchart LR
  Part["Input Solid B-Rep (@barocss/cad)"] --> Draft["General Draft Engine (./draft)"]
  Draft --> Enclosure["Plastic Enclosure Suite (./plastics)"]
  Enclosure --> Classify["classifyMoldFaces & extractPartingLine"]
  Classify --> Parting["buildMoldPartingAndShutOffs (Shut-Offs + Skirt)"]
  Parting --> Split["buildMoldToolingSplit (Cavity + Core + Side Sliders)"]
  Split --> Check["checkBrep({ strict: true }) & Volume Conservation"]
```

---

## 2. Installation & Requirements

- **Runtime**: Node.js `>= 22.19.0`, modern browsers, or Web Workers (pure ESM, `"type": "module"`, `"sideEffects": false`).
- **Peer / Workspace Dependency**: `@barocss/cad` (`0.5.63`).
- **License**: MIT.

### Install from GitHub Release Tarballs

```json
{
  "dependencies": {
    "@barocss/cad": "https://github.com/barocss/cad/releases/download/v0.5.63/barocss-cad-0.5.63.tgz",
    "@barocss/plugin-mold-plastics": "https://github.com/barocss/cad/releases/download/v0.5.63/barocss-plugin-mold-plastics-0.5.63.tgz"
  }
}
```

### Subpath Exports

| Import Path | Contents |
| :--- | :--- |
| `@barocss/plugin-mold-plastics` | Full barrel (Mold Tooling Split + Plastic Enclosure Suite + General Draft Engine + SPI v3 manifest) |
| `@barocss/plugin-mold-plastics/mold` | `classifyMoldFaces`, `extractPartingLine`, `buildMoldPartingAndShutOffs`, `buildMoldToolingSplit` |
| `@barocss/plugin-mold-plastics/plastics` | `plasticRibNetwork`, `plasticMountingBoss`, `plasticSnapFit`, `plasticSnapCatch`, `plasticLipGroove`, `HEAT_SET_INSERT_PRESETS` |
| `@barocss/plugin-mold-plastics/draft` | `analyzeDraftTangentChain`, `draftWallsNeutralPlane`, `draftFromPartingLine`, `draftPreFilletedWalls` |
| `@barocss/plugin-mold-plastics/plugin` | `moldPlasticsPlugin`, `createMoldPlasticsPlugin`, `MOLD_PLASTICS_PLUGIN_ID`, `MOLD_PLASTICS_ACTION_IDS`, `MOLD_PLASTICS_VIEW_IDS` |

---

## 3. Quick Start (Runnable TypeScript Examples)

### Example 1: Cavity, Core & Side-Core Slider Tooling Split

```ts
import { createBoxBrep } from '@barocss/cad/api';
import {
  classifyMoldFaces,
  buildMoldToolingSplit,
} from '@barocss/plugin-mold-plastics/mold';

const housing = createBoxBrep(80, 50, 24, { origin: [-40, -25, 0], id: 'housing' });

const classifications = classifyMoldFaces(housing, [0, 0, 1], 1.5);
console.log(classifications.map(f => `${f.faceId}: ${f.category}`));

const split = buildMoldToolingSplit({
  part: housing,
  id: 'housing_mold',
  pullDirection: [0, 0, 1],
  minDraftAngleDeg: 1.5,
  moldBlockPaddingMM: 20,
  moldBlockMarginZMM: 15,
  partingMode: 'radiated',
  sideCoreDirections: [[1, 0, 0]],
});

console.log({
  strictValid: split.strictValid, // { cavity: true, core: true, sideCores: true }
  volumesMM3: split.volumesMM3,
});
```

### Example 2: DFM-Checked Heat-Set Insert Boss & Rib Network

```ts
import { part } from '@barocss/cad/api';
import { evaluateCadPart, outputOf } from '@barocss/cad';
import {
  plasticMountingBoss,
  plasticRibNetwork,
  HEAT_SET_INSERT_PRESETS,
} from '@barocss/plugin-mold-plastics/plastics';

// Build an open-top shelled enclosure (2.5 mm wall)
const shellPart = part('case')
  .box({ w: 80, d: 60, h: 25 })
  .shell({ t: 2.5, open: [s => s.faces().top()] });
const baseBrep = outputOf(evaluateCadPart(shellPart.doc), shellPart.bodies()[0]).brep;

// Add an M3 brass heat-set insert mounting boss on the interior floor plane
const withBoss = plasticMountingBoss(baseBrep, {
  plane: { origin: [40, 30, 2.5], normal: [0, 0, 1] },
  center: [0, 0],
  boreMode: 'heat-set',
  insertSize: 'M3', // uses HEAT_SET_INSERT_PRESETS.M3 (OD 8.0 mm, bore 4.6 mm)
  height: 10,
  draftDeg: 1.5,
  gussetCount: 4,
  enforceDfm: true,
});

// Add an intersecting stiffening rib network (thickness <= 0.75 * 2.5 mm wall)
const withRibs = plasticRibNetwork(withBoss.brep, {
  plane: { origin: [40, 30, 2.5], normal: [0, 0, 1] },
  lines: [
    [[-25, -15], [25, -15]],
    [[-25, 15], [25, 15]],
  ],
  thickness: 1.5,
  height: 8,
  draftDeg: 1.0,
  maxWallRatio: 0.75,
  enforceDfm: true,
});

console.log(HEAT_SET_INSERT_PRESETS.M3, withRibs.ribCount, withRibs.measuredWallThickness);
```

### Example 3: 3D Parting-Line Step Draft & Cantilever Snap-Fit with Mating Catch

```ts
import { createBoxBrep } from '@barocss/cad/api';
import {
  draftFromPartingLine,
  plasticSnapFit,
} from '@barocss/plugin-mold-plastics';

const block = createBoxBrep(40, 30, 20, { id: 'enclosure_half' });

const drafted = draftFromPartingLine(block, {
  faces: ['enclosure_half.side0', 'enclosure_half.side1', 'enclosure_half.side2', 'enclosure_half.side3'],
  pullDirection: [0, 0, 1],
  angleDeg: 3,
  angle2Deg: 2,
  partingCoordinate: 10,
  mode: 'step',
  stepOffsetMM: 0.8,
});

const snapped = plasticSnapFit(drafted.brep, {
  style: 'cantilever',
  plane: { origin: [20, 15, 20], normal: [0, 0, 1] },
  position: [0, -10],
  baseThickness: 1.8,
  tipThickness: 1.1,
  beamLength: 10,
  width: 6,
  hookUndercut: 0.8,
  entryAngleDeg: 30,
  retentionAngleDeg: 80,
  catchStyle: 'through',
  catchClearance: 0.2,
});

console.log(drafted.check.valid, snapped.matingCatch?.operation);
```

---

## 4. Complete Public API Reference

### 4.1 Mold Tooling Split (`./mold`)

| Function | Parameters & Units | Defaults & Valid Domain | Returns |
| :--- | :--- | :--- | :--- |
| `classifyMoldFaces(part, pullDirection?, minDraftAngleDeg?)` | `part: Brep`, `pullDirection: Point`, `minDraftAngleDeg: number` (`deg`) | `pullDirection = [0, 0, 1]` (finite non-zero 3D vector); `minDraftAngleDeg = 1.5` (`[0, 89)`) | `readonly MoldFaceClassification[]` (`category`, `minDraftAngleDeg`, `maxDraftAngleDeg`, `avgNormalDotPull`, `colorHex`) |
| `extractPartingLine(part, pullDirection?, minDraftAngleDeg?, partingZOverride?)` | `part: Brep`, `pullDirection?: Point`, `minDraftAngleDeg?: number` (`deg`), `partingZOverride?: number` (`mm`) | `minDraftAngleDeg = 1.5` (`[0, 89)`); `partingZOverride` finite if set | `MoldPartingLineChain` (`edgeIds`, `polyline`, `curve`, `closed`, `partingZ`, `nonPlanarAmplitudeMM`) |
| `buildMoldPartingAndShutOffs(part, pullDirection?, moldBlockPaddingMM?, partingMode?, partingZOverride?, minDraftAngleDeg?)` | `moldBlockPaddingMM: number` (`mm`), `partingMode: 'radiated' \| 'ruled'`, `partingZOverride?: number` (`mm`), `minDraftAngleDeg?: number` (`deg`) | `moldBlockPaddingMM = 20` (finite `>= 0`, floored internally to `>= 2 mm` margin); `partingMode = 'radiated'`; `minDraftAngleDeg = 1.5` | `MoldPartingSurfaceResult` (`partingLine`, `shutOffs`, `partingSheet`, `partingMode`) |
| `buildMoldToolingSplit(options)` | `MoldToolingSplitOptions` (see table below) | Strict manifold `part` (`bodies.length > 0`, `faces.length > 0`) | `MoldToolingSplitResult` (`cavitySolid`, `coreSolid`, `sideCoreSolids`, `shutOffs`, `partingSurface`, `volumesMM3`, `strictValid`) |

#### `MoldToolingSplitOptions`

| Option | Type | Unit | Default | Valid Range / Constraint |
| :--- | :--- | :--- | :--- | :--- |
| `part` | `Brep` | — | *(required)* | Closed solid B-Rep with finite vertex coordinates |
| `id` | `string` | — | `'mold_split'` | Identifier prefix for generated solids & faces |
| `pullDirection` | `Point` | unitless | `[0, 0, 1]` | Finite 3D vector with Euclidean norm `> 1e-12` |
| `minDraftAngleDeg` | `number` | `deg` | `1.5` | Finite angle in `[0, 89)` |
| `moldBlockPaddingMM` | `number` | `mm` | `20` | Finite `>= 0` (XY stock margin around part AABB) |
| `moldBlockMarginZMM` | `number` | `mm` | `max(12, pad * 0.75)` | Finite `>= 0` (pull-axis stock margin above/below part) |
| `partingMode` | `'radiated' \| 'ruled'` | — | `'radiated'` | Outward skirt construction from parting polyline to stock boundary |
| `partingZOverride` | `number` | `mm` | auto-detected | Finite pull-axis coordinate overriding automatic parting elevation |
| `sideCoreDirections` | `readonly Point[]` | unitless | `[]` | Each slider vector must be finite and non-zero; duplicate/subsumed sliders are safely skipped without slider-slider interference |

### 4.2 Plastic Enclosure DFM Suite (`./plastics`)

| Function / Constant | Key Options & Units | Defaults & Valid Bounds | Returns |
| :--- | :--- | :--- | :--- |
| `plasticRibNetwork(target, options)` | `face?: string` XOR `plane?: PlasticPlacementPlane`, `lines: [XY, XY][]` (`mm`), `thickness` (`mm`), `height?` (`mm`), `upToNext?: boolean`, `direction?: 'positive' \| 'negative'`, `draftDeg?` (`deg`), `rootFilletRadius?` (`mm`), `maxWallRatio?`, `enforceDfm?: boolean` | `lines.length >= 1` (each segment length `> 1e-4 mm`); `thickness > 0`; `draftDeg = 1.5` (`[0, 15]`); `rootFilletRadius = 0` (`>= 0`); `maxWallRatio = 0.75` (`> 0`); `enforceDfm = true` | `PlasticRibNetworkResult` (`brep`, `ribCount`, `measuredWallThickness`, `resolvedHeights`) |
| `plasticMountingBoss(target, options)` | `face?` / `plane?`, `center: XY` (`mm`), `boreMode?: 'screw' \| 'heat-set'`, `insertSize?: 'M2' \| 'M2.5' \| 'M3' \| 'M4' \| 'M5'`, `outerDiameter?` (`mm`), `height` (`mm`), `holeDiameter?` (`mm`), `holeDepth?` (`mm`), `draftDeg?` (`deg`), `gussetCount?`, `gussetThickness?`, `gussetHeight?`, `gussetLength?`, `gussetAngleDeg?`, `enforceDfm?`, `maxWallRatio?` | `height > 0`; `outerDiameter > holeDiameter > 0`; `0 < holeDepth <= height`; `draftDeg = 1.5` (`[0, 15]`); `gussetCount = 4` (integer `[0, 12]`); `maxWallRatio = 0.75` | `PlasticMountingBossResult` (`brep`, `outerDiameter`, `topOuterDiameter`, `holeDiameter`, `gussetCount`, `measuredWallThickness`) |
| `HEAT_SET_INSERT_PRESETS` | Frozen lookup keyed by `HeatSetInsertSize` (`M2`..`M5`) | `M2` (OD `6.4`), `M2.5` (OD `7.2`), `M3` (OD `8.0`), `M4` (OD `9.6`), `M5` (OD `11.2`) in `mm` | `Readonly<Record<HeatSetInsertSize, HeatSetInsertSpec>>` |
| `plasticSnapFit(target, options)` | Union of `style: 'cantilever'` (`position`, `baseThickness`, `tipThickness`, `beamLength`, `width`, `hookUndercut`, `entryAngleDeg?`, `retentionAngleDeg?`, `catchStyle?`, `catchClearance?`) and `style: 'annular'` (`center`, `innerRadius`, `wallThickness`, `beamLength`, `hookUndercut`, `reliefSlotCount?`, `reliefSlotWidth?`) | All lengths finite `> 0`; `entryAngleDeg = 30` (`(5, 85)`), `retentionAngleDeg` (`(5, 89]` cantilever, `(5, 85]` annular); `reliefSlotCount = 0` (`0` or integer `[2, 12]` with `count * width < 2 * pi * innerRadius`) | `PlasticSnapFitResult` (`brep`, `style`, `hookSolid`, optional `matingCatch`) |
| `plasticSnapCatch(target, options)` | `face?` / `plane?`, `center: XY`, `style?: SnapGrooveStyle`, `width`, `height`, `depth` (`mm`), `wallThickness?`, `leadIn?`, `angleDeg?` | `width > 0`, `height > 0`, `depth > 0` (`mm`), all finite | `Brep` (strict manifold solid with catch pocket or lug) |
| `plasticLipGroove(target, options)` | `face: string`, `mode: 'lip' \| 'groove'`, `side?: 'inner' \| 'outer'`, `lipHeight` (`mm`), `lipThickness` (`mm`), `clearance?` (`mm`) | `lipHeight > 0`, `lipThickness > 0`, `clearance >= 0` (default `0.15 mm`); `lipThickness + clearance < rimWallThickness` | `PlasticLipGrooveResult` (`brep`, `mode`, `side`, `effectiveWidth`) |

### 4.3 General Draft Engine (`./draft`)

| Function | Purpose & Parameters | Valid Domain & Key Invariants | Returns |
| :--- | :--- | :--- | :--- |
| `analyzeDraftTangentChain(brep, options)` | `seedFaces: string[]`, `pullDirection: Point`, `tangentToleranceDeg = 0.5` (`deg`), `propagate = true` | Traverses G1-connected planar, cylindrical, and spline walls sharing smooth edges (`normalAngleDeg <= tangentToleranceDeg`) | `DraftTangentChainReport` |
| `draftWallsNeutralPlane(brep, options)` | `faces: string[]`, `pullDirection: Point`, `angleDeg` (`deg`), `neutralPlane?: number \| DraftPlaneSpec`, `tangentPropagation = true` | Tilts wall chains about `neutralPlane` while maintaining strict solid topology | `NeutralPlaneDraftResult` |
| `draftFromPartingLine(brep, options)` | `faces: string[]`, `pullDirection: Point`, `angleDeg` (`deg`), `angle2Deg?` (`deg`), `mode?: 'one-sided' \| 'two-sided' \| 'step'`, `partingCoordinate?` / `partingCurve?` / `partingEdges?`, `stepOffsetMM?` (`mm`), `samplesPerSegment = 8` | Monotonically reparameterizes miter corners (zero fold-back), skips degenerate unselected step ledges, and preserves prismatic through-hole inner loops | `PartingLineDraftResult` |
| `draftPreFilletedWalls(brep, options)` | Extends `NeutralPlaneDraftOptions` with `continuityOverride?: 'G1' \| 'G2'`, `g2Tension?`, `filletRadiusScale?`, `overrideFilletRadiusMM?`, `includeChamfers = false` | Recognizes existing edge blends, heals to sharp intermediate B-Rep, applies neutral-plane draft, and restores G1/G2 fillets | `PreFilletedWallDraftResult` |

---

## 5. Error Handling, Refusal Codes & Safety Limits

All failure paths refuse deterministically before mutating input B-Reps or propagating `NaN` / non-manifold geometry:

| Error / Diagnostic Code | Thrown Class | Trigger Condition | Recovery Guidance |
| :--- | :--- | :--- | :--- |
| `[INVALID_INPUT]` | `Error` | Missing/empty `part`, zero or non-finite `pullDirection`, `minDraftAngleDeg` outside `[0, 89)`, negative/non-finite `moldBlockPaddingMM` or `moldBlockMarginZMM`, non-finite `partingZOverride`, or invalid `sideCoreDirections` | Supply finite dimensions, non-zero pull/slider vectors, and draft threshold in `[0, 89)` deg. |
| `[MOLD_BOOLEAN_FAILED]` | `Error` | Overlapping mold block / part / side-core Boolean subtraction fails strict validation or part completely consumes cavity/core blank | Increase `moldBlockPaddingMM` / `moldBlockMarginZMM` so the mold stock encloses the part with positive wall margin. |
| `PLASTIC_INVALID_PARAMETER` | `BarocssError` (`PARAMETER` / `INPUT`) | Non-finite coordinates, `draftDeg` outside `[0, 15]`, zero/negative rib/boss/snap dimensions, `holeDiameter >= outerDiameter`, or `reliefSlotCount * reliefSlotWidth >= 2 * pi * innerRadius` | Keep dimensions finite and positive, `draftDeg` in `[0, 15]`, and bore diameters smaller than boss OD. |
| `PLASTIC_WALL_THICKNESS_VIOLATION` | `BarocssError` (`PARAMETER`) | `ribThickness / measuredWallThickness > maxWallRatio` (default `0.75`), gusset thickness exceeds DFM wall ratio, or lip thickness exceeds rim width | Reduce rib/gusset thickness to `<= 60%–75%` of host shell wall thickness to prevent sink marks, or pass `enforceDfm: false` when intentional. |
| `PLASTIC_DRAFT_COLLAPSE` | `BarocssError` (`GEOMETRY` / `PARAMETER`) | Excessive `draftDeg` relative to feature height tapers the rib top or boss top diameter to `<= 0 mm` | Reduce `draftDeg` or increase base thickness / outer diameter. |
| `PLASTIC_GEOMETRY_INVALID` | `BarocssError` (`GEOMETRY`) | Resulting union/difference solid fails `checkBrep(brep, { strict: true })` (e.g., grazing coplanar tangency outside host shell) | Anchor the feature plane inside the host wall boundary so ribs/bosses intersect the target solid cleanly. |
| `BrepError('GEOMETRY' \| 'INPUT')` | `BrepError` | `draftFromPartingLine` miter span collapses to `<= 0`, outer draft intrudes into an interior through-hole, or interior hole wall is selected directly for outer parting draft | Reduce draft angle/parting span or draft interior bores separately via neutral-plane draft. |

---

## 6. SPI v3 & Studio Integration

Register `moldPlasticsPlugin` with `CadPluginHostV3` in BaroCSS CAD Studio or headless Node/Worker hosts:

```ts
import { CadPluginHostV3 } from '@barocss/cad/plugin';
import {
  moldPlasticsPlugin,
  MOLD_PLASTICS_PLUGIN_ID,
  MOLD_PLASTICS_ACTION_IDS,
  MOLD_PLASTICS_VIEW_IDS,
} from '@barocss/plugin-mold-plastics/plugin';

const host = new CadPluginHostV3();
host.register(moldPlasticsPlugin);

console.log(MOLD_PLASTICS_PLUGIN_ID); // 'barocss.plugin.mold-plastics'
console.log(MOLD_PLASTICS_ACTION_IDS); // moldToolingSplit, plasticEnclosureDfm, generalDraftWalls
console.log(MOLD_PLASTICS_VIEW_IDS); // moldTooling, plasticSuite, draftEngine
```

- **Declared Permissions**: `['brep:read']` (read-only analysis/manifest views; pure functional B-Rep constructors return new immutable `Brep` instances).
- **Contributed Actions**: `barocss.mold-plastics.mold-tooling-split`, `barocss.mold-plastics.plastic-enclosure-dfm`, `barocss.mold-plastics.general-draft-walls`.
- **Contributed Views**: `barocss.mold-plastics.mold-tooling-view` (`dock`), `barocss.mold-plastics.plastic-suite-view` (`dock`), `barocss.mold-plastics.draft-engine-view` (`inspector`).

---

## 7. Geometry Invariants & Verification

1. **Strict Manifold B-Rep Guarantee**: Every solid output (`cavitySolid`, `coreSolid`, `sideCoreSolids[i].solid`, `plasticRibNetwork().brep`, `plasticMountingBoss().brep`, `plasticSnapFit().brep`, `plasticLipGroove().brep`, and all three draft modes) is validated with `checkBrep(brep, { strict: true })`.
2. **Mold Volume Conservation**: Across cavity, core, side-core sliders, and part pockets:
   `cavitySolid + coreSolid + sum(sideCores) + partVolume === moldBlockTotal` (within analytic Boolean tolerance).
3. **Curved-Host Shut-Off Fidelity**: Non-planar inner hole loops (such as radial ports on cylindrical housings) clone the exact host NURBS surface and coedge pcurves into strict-valid open shut-off sheets (`checkBrep(shutOff.sheet, { strict: true }).valid === true`).
4. **Through-Hole Preservation in Parting Draft**: Prismatic through-holes unaffected by outer wall draft retain their exact `inner` cap loops and bore walls without silent deletion.

### Verification Commands

```bash
pnpm --filter @barocss/plugin-mold-plastics build:library
pnpm --filter @barocss/plugin-mold-plastics type-check
pnpm --filter @barocss/plugin-mold-plastics lint
pnpm --filter @barocss/plugin-mold-plastics test
```
