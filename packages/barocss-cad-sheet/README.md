# @barocss/cad-sheet

> **Sheet-Metal Modeling, Flat-Pattern Unfolding, DXF/SVG Nesting & CNC Joinery for BaroCSS CAD**

`@barocss/cad-sheet` provides complete sheet-metal fabrication modeling—base plates, contour/edge/path/lofted flanges, hems, jogs, stamped forming tools, bend-table K-factor calculations, exact B-rep flat-pattern unfolding to DXF/SVG, 2D sheet nesting, press-brake bend sequence simulation, and CNC/laser-cut joinery—built on top of the `@barocss/cad` B-rep kernel.

---

## Why a Separate Package?

Although bent sheet-metal enclosures and laser-cut plates are represented as exact 3D B-rep solids, their authoring workflows rely on manufacturing-specific rules: constant wall thickness, bend allowance/deduction, K-factor & press-brake bend tables, corner overlap/relief cutouts, stamped louvers/burring collars/knockouts, flat-pattern development, and 2D sheet nesting. Separating these 24 modules (~570 KB) into `@barocss/cad-sheet` keeps `@barocss/cad` focused on core 3D modeling while letting apps opt in cleanly via `registerCadSheetOperations()`.

---

## What This Package Does

| Area | Capabilities | Feature Kinds / APIs |
| --- | --- | --- |
| **Base & Folding Features** | Base plates, contour flanges, solid-to-sheet conversion, edge flanges (with closed-corner overlaps), hems, jogs, sketched bends, curved path flanges, and lofted transitions | `sheet-base`, `sheet-contour`, `sheet-convert`, `sheet-flange`, `sheet-hem`, `sheet-jog`, `sheet-bend`, `sheet-path-flange`, `sheet-lofted-flange`, `sheet-corner-relief` |
| **Stamped Forming Tools** | Stiffening beads, ventilation louvers, bridge lances, flanged burring collars (extruded holes), electrical knockouts, PCB card guides, dimples, corner gussets, and perforation arrays | `sheet-bead`, `sheet-louver`, `sheet-bridge-lance`, `sheet-extruded-hole`, `sheet-knockout`, `sheet-card-guide`, `sheet-dimple`, `sheet-gusset`, `sheet-perforate` |
| **CNC / Laser Joinery** | Interlocking tab-and-slot joints, finger/box joints, and CNC inside-corner dogbone/T-bone reliefs | `tab-and-slot`, `finger-joint`, `dogbone`, `DogboneStyle` |
| **Bend Math & Bend Tables** | Exact bend allowance, outside setback, bend deduction, K-factor lookup/interpolation, and strict provenance validation (`source` / `estimate`) | `bendAllowance`, `outsideSetback`, `bendDeduction`, `bendTableProblem`, `lookupBend`, `rowKFactor` |
| **Flat Pattern & Shop DXF** | Develops 3D bent B-rep sheet skins into exact 2D outlines (with bend centerlines, bend-up/bend-down directions, included angles, and formed-feature annotations) and exports shop-ready DXF | `flatPattern`, `flatPatternOf`, `flatPatternDxf`, `includedBendAngle` |
| **2D Nesting, Corner Relief & Bend Sequencing** | Corner relief geometry, multi-sheet 2D bin nesting to DXF/SVG, material K-factor lookup, and press-brake bend sequence collision simulation | `nestSheetParts2D`, `exportNestedSheetDxf`, `exportNestedSheetSvg`, `generateCornerRelief`, `simulateBendSequence`, `lookupMaterialKFactor` |

---

## Subpath Exports

| Subpath | Contents |
| --- | --- |
| `@barocss/cad-sheet` | Complete public API (bend math, flat-pattern unfolding, DXF export, nesting, corner relief, bend sequencing, `registerCadSheetOperations`) |
| `@barocss/cad-sheet/flat` | Flat-pattern unfolder and DXF exporter (`flatPattern`, `flatPatternDxf`, `includedBendAngle`) |
| `@barocss/cad-sheet/bend-table` | Bend math and bend-table validation/lookup (`bendAllowance`, `bendDeduction`, `outsideSetback`, `bendTableProblem`, `lookupBend`, `rowKFactor`) |
| `@barocss/cad-sheet/nesting` | 2D nesting, corner relief generators, material K-factors, and press-brake bend sequence simulation |
| `@barocss/cad-sheet/registry` | `evaluateCadPart` plugin registration (`registerCadSheetOperations`, `CAD_SHEET_OPERATION_KINDS`, `CAD_JOINERY_OPERATION_KINDS`) |

---

## Quick Start

### 1. Register Sheet-Metal Features & Unfold to Shop DXF

`@barocss/cad-sheet` is side-effect-free (`"sideEffects": false`). Call `registerCadSheetOperations()` once at startup (idempotent) to enable all 19 sheet-metal + 3 joinery feature kinds and `flatPatternOf`:

```ts
import { evaluateCadPart, outputOf } from '@barocss/cad';
import {
  registerCadSheetOperations,
  flatPatternOf,
  flatPatternDxf,
} from '@barocss/cad-sheet';

registerCadSheetOperations();

const snapshot = evaluateCadPart({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    {
      id: 'plate',
      kind: 'sheet-base',
      sketch: { kind: 'rectangle', min: [0, 0], max: [120, 80] },
      thickness: 1.5,
      bendRadius: 2,
      kFactor: 0.4,
    },
    {
      id: 'flange',
      kind: 'sheet-flange',
      target: 'plate',
      edges: ['plate.side0|plate.top'],
      length: 30,
      angle: 90,
    },
  ],
});

const folded = outputOf(snapshot, 'flange');
const flat = flatPatternOf(folded);
const dxf = flatPatternDxf(flat, { profile: 'shop' });
```

### 2. Nest 2D Parts & Simulate Press-Brake Sequence

```ts
import {
  nestSheetParts2D,
  exportNestedSheetDxf,
  lookupMaterialKFactor,
} from '@barocss/cad-sheet/nesting';

const kInfo = lookupMaterialKFactor('AL-5052-H32', 'air-bending', 2.0, 2.0);
console.log(kInfo.kFactor);
```

---

## Architecture & Dependencies

- **Depends on**: `@barocss/cad` (core B-rep/math primitives & `PartOperationRegistry` hooks)
- **Depended on by**: `@barocss/cad-model`, `apps/cad-studio` (auto-registers on model engine load)
- **No UI / No GPU / No Model-Layer Coupling**: Strictly headless sheet-metal geometry and manufacturing logic.
