# BaroCSS CAD SDK API Conventions & Compatibility Reference

This document is the canonical reference for calling conventions, parameter aliases, positional vs. options-object overloads, and return wrapper shapes across the five core SDK packages:

- `@barocss/cad` (B-Rep kernel, 2D/3D GCS, assembly solver, STEP/STL/mesh I/O)
- `@barocss/cad-cae` (3D structural/modal/buckling FEA, space-frame DSM, workholding, solver bridge)
- `@barocss/cad-sheet` (sheet-metal bends, DIN 6935 K-factor, flat-pattern unfolding & coordinate mapping)
- `@barocss/cad-frames` (structural framing & mitered weldments)
- `@barocss/cad-parts` (standard mechanical hardware, gears, drives, bolt torque)

All aliases and overloads documented below are **100% backward-compatible**: canonical parameter names and return structures remain unchanged, while conflicting aliases or non-finite inputs fail fast with `RangeError` or package-typed errors.

---

## 1. Physics & FEA Parameter Aliases (`@barocss/cad-cae`)

### Poisson's Ratio (`poissonsRatio` / `poissonRatio`)

Every structural solver accepts **both** `poissonsRatio` (plural) and `poissonRatio` (singular):

| API | Canonical Field | Accepted Alias | Valid Range | Default |
| --- | --- | --- | --- | --- |
| `solveStructuralFea3D` / `prepareStructuralFeaSystem` | `material.poissonsRatio` | `material.poissonRatio` | `(-1, 0.5)` | Required |
| `solveStructuralModal` | `material.poissonsRatio` | `material.poissonRatio` | `(-1, 0.5)` | Required |
| `solveLinearBuckling` | `material.poissonsRatio` | `material.poissonRatio` | `(-1, 0.5)` | Required |
| `solveSpaceFrame3D` | `member.material.poissonRatio` | `member.material.poissonsRatio` | `(-1, 0.5)` | `0.3` |
| `evaluateWorkholdingElasticDeflection` | `options.poissonRatio` | `options.poissonsRatio` | `(-1, 0.5)` | `0.33` |
| `exportCalculixDeck` / `exportElmerSif` / `generateHollomonPlasticCurve` | `material.poissonsRatio` | `material.poissonRatio` | `(-1, 0.5)` | Required (`0.3` for Hollomon) |

- Supplying both `poissonsRatio` and `poissonRatio` with equal finite values (within `1e-12`) succeeds.
- Supplying both with different values throws `RangeError("conflicting poissonsRatio ... and poissonRatio ...")`.
- Helpers exported from `@barocss/cad-cae`: `resolvePoissonsRatio`, `resolveOptionalPoissonsRatio`, `normalizeFeaMaterialInput`.

### Boundary Constraints & Nodal Loads (`constraints` / `fixedConstraints`, `loads` / `referenceLoads`)

| API | Canonical Fields | Accepted Aliases | Conflict Rule |
| --- | --- | --- | --- |
| `solveStructuralFea3D` / `prepareStructuralFeaSystem` | `constraints`, `loads` | `fixedConstraints`, `referenceLoads` | Supplying both throws `RangeError` |
| `solveStructuralModal` | `fixedConstraints` | `constraints` | Supplying both throws `RangeError` |
| `solveLinearBuckling` | `fixedConstraints`, `referenceLoads` | `constraints`, `loads` | Supplying both throws `RangeError` |

Helper exported from `@barocss/cad-cae`: `normalizeFeaBoundaryInput`.

---

## 2. Positional vs. Options-Object Overloads

Functions that historically used positional scalar arguments also accept a self-documenting options object:

| Package | Function | Positional Signature | Options-Object Overload | Return Shape |
| --- | --- | --- | --- | --- |
| `@barocss/cad-cae` | `voxelizeBrepToHexFeaMesh` | `(brep, targetVoxelSizeMM, options?)` | `(brep, { targetVoxelSizeMM, minAxisDivisions?, preserveHoles?, minHoleDivisions?, maxAutoRefinedCells? })` | `BrepVoxelFeaMeshResult` |
| `@barocss/cad-sheet` | `din6935EffectiveKFactor` | `(baseKFactor, innerRadius, thickness, threshold?)` | `({ baseKFactor, innerRadius, thickness, threshold? })` | `{ kFactor: number, classification: 'bend' \| 'roll' }` |
| `@barocss/cad-parts` | `computeTighteningTorqueNm` | `(nominalDiameterMm, preloadN, nutFactorK?)` | `({ nominalDiameterMm, preloadN, nutFactorK? })` | `number` (N·m) |
| `@barocss/cad-parts` | `computeBoltPreloadN` | `(torqueNm, nominalDiameterMm, nutFactorK?)` | `({ torqueNm, nominalDiameterMm, nutFactorK? })` | `number` (N) |

Mixing an options object with trailing positional arguments is rejected immediately with `RangeError` (or `SheetMetalError` with code `'PARAMETER'` for `@barocss/cad-sheet`).

---

## 3. 2D GCS Entity & Constraint Field Aliases (`@barocss/cad`)

`solveGcs2D`, `analyzeGcsDofNullspace`, and `diagnoseMinimalConflictGcs2D` automatically run `normalizeGcsSketch2(sketch)` (also exported from `@barocss/cad`):

| Entity / Constraint | Canonical Field(s) | Accepted Aliases |
| --- | --- | --- |
| `GcsLine2` | `startPointId`, `endPointId` | `p1`/`start`, `p2`/`end` |
| `GcsCircle2` | `centerPointId` | `center`, `centerId` |
| `GcsArc2` | `centerPointId`, `startPointId`, `endPointId` | `center`/`centerId`, `p1`/`start`, `p2`/`end` |
| `fixed`, `point-on-line`, `midpoint`, `point-on-circle` | `pointId` | `point` |
| `coincident`, `distance`, `symmetric` | `pointA`, `pointB` | `point1`/`p1`, `point2`/`p2` |
| `horizontal`, `vertical`, `length`, `point-on-line`, `midpoint`, `tangent-line-*`, `curvature-line-spline` | `lineId` | `line`, `entityId` |
| `equal-length`, `parallel`, `perpendicular`, `angle` | `lineA`, `lineB` | `line1`/`l1`, `line2`/`l2` |
| `symmetric` | `axisLineId` | `axis`, `axisLine` |
| `point-on-circle`, `radius`, `tangent-line-circle` | `circleId` | `circle` |
| `concentric`, `equal-radius`, `tangent-circle-circle` | `circleA`, `circleB` | `circle1`, `circle2` |
| `arc-radius`, `tangent-line-arc`, `curvature-arc-spline` | `arcId` | `arc` |
| `tangent-arc-arc` | `arcA`, `arcB` | `arc1`, `arc2` |
| `tangent-*-spline`, `curvature-*-spline` | `splineId` / `splineA`, `splineB` | `spline` / `spline1`, `spline2` |
| `distance`, `length`, `angle`, `radius`, `arc-radius` | `value` | `distance`, `length`, `angle`, `radius` |

Safety guarantees:
- Supplying a canonical field and an alias with different values throws `RangeError`.
- Missing required entity/constraint reference fields throw a descriptive `RangeError` listing the canonical field and aliases.
- Own prototype-pollution keys (`__proto__`, `constructor`, `prototype`) anywhere on sketch/entity/constraint objects are rejected with `RangeError`.

---

## 4. Assembly Mate Field Aliases (`@barocss/cad/assembly`)

- `Assembly.addMate({ kind: 'distance', ... })` accepts canonical `distanceMm` (mm) or the backward-compatible `distance` alias (mm).
- Passing conflicting `distanceMm` and `distance` values, or omitting both / passing a non-finite value, throws `CadAssemblyError` (`CadAssemblyDiagnosticCode.INPUT`) instead of silently defaulting to `0`.

---

## 5. Canonical Return Wrapper & Mesh Conventions

To preserve zero-breaking-change stability across existing callers, return shapes follow four clear categories:

| Category | Representative APIs | Return Shape | Notes |
| --- | --- | --- | --- |
| **Pure B-Rep Constructors** | `createBoxBrep`, `createCylinderBrep`, `extrudeProfileWithHoles`, `booleanOp` | `Brep` | Direct geometry value when no auxiliary engineering report is needed. |
| **Geometry + Engineering Report** | `part().build()` (`PartResult`), `filletBrep`, `shellBrep`, `flatPattern` | `{ brep, ...report }` / `FlatPattern` | Returns geometry alongside diagnostic metadata, bend tables, or failure reports. |
| **Multi-Body Importers** | `importStepToBrep`, `importAssemblyFromStep` | `{ bodies, ... }` / `StepAssembly` | Preserves multi-solid STEP assemblies and occurrence trees. |
| **Sheet Coordinate Mapping** | `mapFlatPointToFolded` vs. `mapFoldedPointToFlat` | `FoldedSheetLocation \| null` (`{ faceId, faceName, kind, point3, normal3, ... }`) vs. `XY \| null` (`[x, y]`) | 2D→3D returns surface frame + `point3`; 3D→2D returns flat `[x, y]` coordinates in mm. |
| **Mesh Processing** | `tessellateBrep` / `readStl` vs. `diagnoseMesh(positions, indices)` vs. `convertMeshToCad({ positions, indices })` | `{ positions: Float32Array \| Float64Array, indices: Uint32Array, normals? }` | Low-level mesh diagnostics take flat `(positions, indices)` typed arrays; high-level converters take a structured mesh object `{ positions, indices }`. |
