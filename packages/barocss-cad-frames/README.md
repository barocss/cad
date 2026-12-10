# @barocss/cad-frames

> **Structural Frames, Weldments, Section Tables & Cut-List Engine for BaroCSS CAD**

`@barocss/cad-frames` provides parametric 3D structural frame modeling, weldment fabrication features, standard section profile tables, and workshop cut-list generation built on top of the `@barocss/cad` B-rep kernel.

---

## Why a Separate Package?

`@barocss/cad` focuses on the core geometric kernel (sketches, B-rep / NURBS modeling, Booleans, fillets, shells, surfaces). Structural weldment workflows—standard cross-sections (RHS, pipes, channels, I-beams, T-slot extrusions), corner mitering/coping/notching, gusset plates, fillet weld beads, bolted mounting hardware, and shop-floor cut lists—are domain-specific fabrication tools. Separating them into `@barocss/cad-frames` keeps the core kernel lightweight while allowing frame applications and CAD Studio to plug them into `evaluateCadPart` on demand.

---

## What This Package Does

| Area | Capabilities | Feature Kinds / APIs |
| --- | --- | --- |
| **Structural Cross-Sections** | Exact closed-form B-rep section profiles (area, centroid, bounding box, segment role names) for rectangular tubes, round tubes, angles, channels, I/H-beams, and T-slot profiles | `frameSection`, `anchorPoint`, `loopBox`, `FRAME_ANCHORS` |
| **User Section Tables** | Strict validation and lookup for user-supplied steel/aluminum profile catalogues with provenance (`source` / `estimate`) enforcement | `sectionTableProblem`, `lookupSection`, `SectionTable` |
| **Frame Members & Multi-Member Frames** | Straight, circular-arc, and tangent-bent structural members placed along 3D skeletons with anchors, roll, mirroring, corner mitres, butts, fish-mouth copes, holesaw/V-notches, weld gaps, and ordered multi-member trims | `frame-member`, `frame` |
| **Weldment Plates & Beads** | Corner gusset plates, square-end over/inset end caps, and mitred fillet weld beads with shared-seam ownership and exact seam-length / volume reporting | `gusset`, `end-cap`, `weld-bead`, `loopArea`, `loopPerimeter` |
| **Structural Connections Hardware** | Bolted column base plates, single/clevis lifting lugs, DIN 3567 U-strap / P-clip tube clamps, and bolted splice (fish) plates placed directly on member faces | `frame-base-plate`, `frame-lug`, `frame-clamp`, `frame-splice`, `buildFrameBasePlate`, `buildFrameLugSolids`, `buildFrameClampSolid`, `buildFrameSplicePlate` |
| **Workshop Cut Lists** | Groups identical/reversible frame members, computes axis length, long-point length, compound mitre/bevel angles, mass, and exports RFC 4180 CSV | `cutPiece`, `cutList`, `cutListCsv`, `CutListError` |

---

## Subpath Exports

| Subpath | Contents |
| --- | --- |
| `@barocss/cad-frames` | Complete public API (sections, cut lists, weldment helpers, section tables, connection builders, `registerCadFramesOperations`) |
| `@barocss/cad-frames/sections` | Structural section generators (`frameSection`, `anchorPoint`, `loopBox`, `FRAME_ANCHORS`) |
| `@barocss/cad-frames/cutlist` | Workshop cut-list computation and CSV export (`cutPiece`, `cutList`, `cutListCsv`) |
| `@barocss/cad-frames/weldment` | Weldment loop geometry & report types (`loopArea`, `loopPerimeter`, `GussetReport`, `EndCapReport`, `BeadReport`) |
| `@barocss/cad-frames/registry` | `evaluateCadPart` plugin registration (`registerCadFramesOperations`, `CAD_FRAMES_OPERATION_KINDS`) |

---

## Quick Start

### 1. Register Frame Features with `evaluateCadPart`

`@barocss/cad-frames` is side-effect-free (`"sideEffects": false`). Call `registerCadFramesOperations()` once at startup (idempotent) to enable all 9 structural frame feature kinds inside `@barocss/cad`'s `evaluateCadPart`:

```ts
import { evaluateCadPart } from '@barocss/cad';
import {
  registerCadFramesOperations,
  cutPiece,
  cutList,
  cutListCsv,
} from '@barocss/cad-frames';

registerCadFramesOperations();

const snapshot = evaluateCadPart({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    {
      id: 'table_frame',
      kind: 'frame',
      section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 6 },
      corners: { default: 'mitre' },
      points: [
        [0, 0, 0],
        [600, 0, 0],
        [600, 400, 0],
        [0, 400, 0],
      ],
      segments: [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 0],
      ],
    },
  ],
});

const pieces = snapshot.outputs.filter(o => o.member).map(o => cutPiece(o));
const list = cutList(pieces, { density: 7850 }); // steel kg/m³
const csv = cutListCsv(list);
```

### 2. Validate a Custom Steel Section Table

```ts
import { sectionTableProblem, lookupSection } from '@barocss/cad-frames';

const rhsTable = {
  id: 'en10219-rhs',
  kind: 'rect-tube' as const,
  estimate: true,
  rows: [
    { size: '40x40x3', width: 40, height: 40, wall: 3, outerRadius: 6, innerRadius: 3 },
  ],
};

if (sectionTableProblem(rhsTable) === null) {
  const entry = lookupSection(rhsTable, '40x40x3');
  console.log(entry);
}
```

---

## Architecture & Dependencies

- **Depends on**: `@barocss/cad` (core B-rep/math primitives & `PartOperationRegistry` hooks)
- **Depended on by**: `@barocss/cad-model`, `apps/cad-studio` (auto-registers on model engine load)
- **No UI / No GPU / No Model-Layer Coupling**: Strictly headless geometry and fabrication logic.
