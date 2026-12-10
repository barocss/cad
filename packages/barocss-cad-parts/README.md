# @barocss/cad-parts

> **Standard Mechanical Parts, Gears, Drives, Shafts, Hardware, Mechanisms & ISO Fits for BaroCSS CAD**

`@barocss/cad-parts` provides parametric, standards-based 3D mechanical component generators—involute gears, belt/chain drives, stepped shafts & keys, rolling bearings, O-ring glands, PCB/panel connectors, helical springs, disc cams, ratchets, Geneva wheels, handwheels, pipe flanges, lobed knobs, hex standoffs, and ISO 286 hole/shaft fit verification—built on top of the `@barocss/cad` B-rep kernel.

---

## Why a Separate Package?

`@barocss/cad` focuses on the core geometric kernel (sketches, B-rep / NURBS modeling, Booleans, fillets, shells, surfaces, threads). Standard mechanical hardware and power-transmission libraries—involute tooth meshing checks, worm-wheel hobbed throats, ISO 286 clearance/interference tables, bearing abutment checks, and catalog-driven hardware—belong in a dedicated mechanical-parts package. Separating them into `@barocss/cad-parts` keeps `@barocss/cad` lean while letting CAD applications and CAD Studio plug all 28 mechanical feature kinds into `evaluateCadPart` via `PartOperationRegistry`.

---

## What This Package Does

| Subpath / Area | Capabilities | Feature Kinds / Key APIs |
| --- | --- | --- |
| **`./gears`** (Power-Transmission Gears) | Exact involute spur & helical gears, internal ring gears, straight & spiral bevel gears, straight spur racks, ZI/ZA cylindrical worms, and throated worm wheels with center-distance, backlash, contact-ratio, and interference checks | `spur-gear`, `internal-gear`, `bevel-gear`, `worm`, `worm-wheel`, `spur-rack` / `spurGear`, `internalGear`, `bevelGear`, `spurRack`, `worm`, `throatedWormWheel`, `checkSpurGearPair`, `checkBevelGearPair`, `checkWormPair` |
| **`./drives`** (Belts, Chains & Couplings) | Roller-chain sprockets, timing/V/flat belt pulleys, open-belt & chain link-count calculators, 3D belt bands, and shaft coupling envelopes with catalog-row validation | `sprocket`, `pulley`, `belt`, `coupling` / `sprocket`, `pulley`, `beltBand`, `couplingEnvelope`, `openBeltLength`, `chainLinks` |
| **`./shafts`** (Shafts & Shaft Hardware) | Stepped shafts with shoulders, chamfers/fillets, retaining-ring grooves, DIN 6885 keyseats, cross/axial holes; parallel keys, hub keyways, circlips/retaining rings, and dowel/taper pins | `shaft`, `key`, `keyway`, `retaining-ring`, `pin` / `shaftSolid`, `keySolid`, `keywayCut`, `ringSolid`, `pinSolid` |
| **`./hardware`** (Bearings, Seals, Connectors & Standard Hardware) | Seated rolling bearings with shaft/housing abutment checks, O-ring glands (squeeze/fill/stretch rules), panel connector cutouts & keep-outs, ANSI/DIN pipe flanges, fluted/lobed clamping knobs, DIN 950 spoked handwheels, PCB hex standoffs, and ISO metric thread helpers | `bearing`, `oring-gland`, `oring`, `connector-opening`, `connector-body`, `pipe-flange`, `lobed-knob`, `handwheel`, `hex-standoff` / `seatedBearing`, `glandCut`, `oringInGland`, `connectorOpening`, `buildPipeFlange`, `buildLobedKnob`, `buildHandwheel`, `buildHexStandoff` |
| **`./mechanisms`** (Springs, Cams & Indexing Mechanisms) | Helical compression springs (open, closed, closed-and-ground) & hooked extension springs, multi-segment disc cams (harmonic, cycloidal, 3-4-5, modified-trapezoid motion laws), ratchet wheels, and external Geneva indexing wheels | `spring`, `cam`, `ratchet-wheel`, `geneva-wheel` / `compressionSpring`, `hookedSpring`, `helicalSweep`, `discCam`, `camLaw`, `buildRatchetWheel`, `buildGenevaWheel` |
| **`./fits`** (ISO 286 Hole/Shaft Fits) | Strict validation and evaluation of ISO 286 tolerance tables (`H7/g6`, `H7/k6`, `H7/p6`, etc.) directly against named B-rep hole and shaft faces, reporting clearance/interference limits and MMC/LMC volume overlap | `fitTableProblem`, `lookupFit`, `fitLimits`, `checkFit`, `isHoleClass`, `FitError` |
| **`./registry`** (Kernel Plugin Bridge) | Registers all 28 mechanical feature kinds (`6` gears + `21` machine/hardware parts + `hex-standoff`) into `@barocss/cad`'s `evaluateCadPart` pipeline | `registerCadPartsOperations`, `unregisterCadPartsOperations`, `CAD_PARTS_REGISTERED_KINDS` |

---

## Installation

```bash
pnpm add @barocss/cad @barocss/cad-parts
```

---

## Quick Start

### 1. Plug Mechanical Parts into `evaluateCadPart`

```ts
import { evaluateCadPart, massPropertiesOf, outputOf } from '@barocss/cad';
import { registerCadPartsOperations } from '@barocss/cad-parts';

// Register all 28 mechanical part & gear feature kinds into @barocss/cad
const dispose = registerCadPartsOperations();

const snapshot = evaluateCadPart({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 'pinion', kind: 'spur-gear', module: 2, teeth: 18, faceWidth: 10, bore: 8 },
    { id: 'wheel', kind: 'spur-gear', module: 2, teeth: 36, faceWidth: 10, bore: 12, mesh: { gear: 'pinion' } },
    { id: 'knob', kind: 'lobed-knob', outerDiameter: 36, height: 14, lobes: 5, boreDiameter: 8 },
  ],
});

const pinion = outputOf(snapshot, 'pinion');
console.log('Pinion volume (mm³):', massPropertiesOf(pinion).volume.toFixed(1));

dispose();
```

### 2. Use Curated Subpaths Directly (Tree-Shakeable)

```ts
import { spurGear, checkSpurGearPair } from '@barocss/cad-parts/gears';
import { compressionSpring, discCam } from '@barocss/cad-parts/mechanisms';
import { buildHandwheel, buildHexStandoff } from '@barocss/cad-parts/hardware';
import { checkFit } from '@barocss/cad-parts/fits';

// Generate an exact involute gear pair and validate meshing geometry
const g1 = spurGear({ module: 2, teeth: 20, faceWidth: 12, boreDiameter: 10 });
const g2 = spurGear({ module: 2, teeth: 40, faceWidth: 12, boreDiameter: 16 });
const pair = checkSpurGearPair(g1.spec, g2.spec);
console.log('Center distance (mm):', pair.centerDistance, 'Contact ratio:', pair.contactRatio.toFixed(2));

// Build a DIN 950 spoked handwheel and an M3 male-female PCB standoff
const wheel = buildHandwheel({ id: 'hw', rimOuterDiameter: 100, rimTubeDiameter: 14, hubDiameter: 28, hubHeight: 24, boreDiameter: 10, spokes: 3 });
const standoff = buildHexStandoff({ id: 'so', style: 'male-female', acrossFlats: 5.5, bodyHeight: 12, boreDiameter: 2.5, studDiameter: 3, studLength: 6 });
```

---

## Package Architecture

```
@barocss/cad              (Core B-rep / NURBS / Boolean / Thread kernel + PartOperationRegistry)
   ▲
   │  depends on (@barocss/cad + @barocss/cad/internal/part-kernel)
   │
@barocss/cad-parts        (Gears, drives, shafts, bearings, springs, cams, hardware, ISO fits)
```

- **Zero cross-domain coupling**: `@barocss/cad-parts` has no dependency on `@barocss/cad-frames`, `@barocss/cad-sheet`, `@barocss/cad-cae`, or `@barocss/cad-interop`.
- **Conformance verified**: Includes 70+ closed-form and quadrature conformance fixtures (`conformance/r6a`, `r12b`, `r12c`) covering involute gear meshes, planetary gearboxes, worm reducers, stepped shafts, bearing seats, O-ring glands, springs, cams, and ISO fits.

---

## Scripts

```bash
pnpm --filter @barocss/cad-parts test           # Run all mechanical parts, gear & conformance suites
pnpm --filter @barocss/cad-parts type-check     # TypeScript strict check
pnpm --filter @barocss/cad-parts lint           # ESLint on src/ and test/
pnpm --filter @barocss/cad-parts build:library  # Emit dist/ ESM + .d.ts declarations
```
