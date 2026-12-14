---
name: cad-kernel-rigor
description: >-
  Adversarial 5-pillar kernel geometry, B-Rep topology, numerical tolerance,
  zero-untested-branch, quantitative assertion, and pre-merge Author != Critic
  review workflow for @barocss/cad and @barocss/plugin-* packages. Use before
  designing, implementing, testing, or reviewing any 2D/3D computational
  geometry, NURBS, B-Rep boolean/blend/shell/surface, mesh, or tolerance algorithm.
---

# Adversarial CAD Kernel Rigor & Pre-Merge Review Protocol

Every core `@barocss/cad` and `@barocss/plugin-*` algorithm must survive adversarial geometric, topological, and floating-point boundary inputs on the first pass. Happy-path axis-aligned unit boxes and convex CCW polygons are necessary smoke checks, never proof of correctness.

Before writing or merging any kernel/plugin PR, satisfy all **5 Pillars of Adversarial Rigor** using the shared deterministic builders in `packages/barocss-cad/test/helpers/adversarial-fixtures.mjs`, pass `pnpm check:antipatterns`, and complete **Pre-Merge Author != Critic Adversarial Review**.

---

## Pillar 1: B-Rep Topology & Multiplicity Invariants

Never assume a single connected closed shell with single-loop convex faces. Test and handle:

1. **Multi-Shell & Disjoint Bodies**:
   - Single `Brep` containing `>= 2` disjoint open or closed shells (`makeTwoDisjointOpenCups()`).
   - Connected-component partitioning must group faces by topological shared-edge adjacency, never flatten distinct shells into one shell or drop secondary shells.
2. **Faces with Inner Loops (Holes) & Concentric Annuli**:
   - Non-adjacent holed faces (`makeThroughHolePlate()`) and coplanar concentric annular openings (`makeHollowTubeSheet()`).
   - Planar cap, untrim, offset, booleans, and face-edit routines must pair outer boundaries with enclosed inner hole loops via signed containment parity (even-odd nesting depth) rather than emitting overlapping solid disks.
3. **Boundary, Seam & Degenerate Edges**:
   - Periodic seam edges (`u = 0` / `u = 1` on cylinders, cones, spheres, tori, revolved/closed-loft NURBS) where two opposite-sense coedges of the *same* face share one 3D seam edge.
   - Open sheet boundary edges (`coedgeCount === 1`) vs manifold interior edges (`coedgeCount === 2` with opposing face-oriented traversal) vs non-manifold refusals (`coedgeCount > 2`).
   - Pole / apex degeneracies (cone apex, sphere poles) where one parametric boundary collapses to a zero-length vertex.
4. **Strict Structural Validation**:
   - Assert `checkBrep(brep, { strict: true }).valid === true` on every produced solid and sheet B-Rep, and verify Euler-Poincare characteristic `V - E + F = 2 * (S - G) + L_inner` where applicable.

---

## Pillar 2: Non-Convex, Non-Star, Winding & High-Aspect Geometry

Never test 2D/3D profile, capping, medial/skeleton, offset, or triangulation code solely on squares or circles:

1. **Non-Convex Centroid-Outside Profiles (`makeLShapePolygon2D()`)**:
   - The area/vertex centroid of an L-shape lies *strictly outside* the polygon. Never use `centroid` as an interior witness point; compute a guaranteed interior point (e.g., midpoint of an ear diagonal or horizontal chord intersection).
2. **Non-Star-Shaped Empty-Kernel Profiles (`makeUShapePolygon2D()`)**:
   - A deep U-channel has an *empty star kernel*: no single point can see all boundary vertices without crossing an edge. Never triangulate or cap a general planar loop with a triangle fan from a single vertex or centroid.
3. **Explicit Winding Reversal (`makeCwPolygon2D(pts)`)**:
   - Callers and upstream surface trims produce both CCW and CW loops. Normalize or branch explicitly on signed shoelace area (`2A = sum(x_i y_{i+1} - x_{i+1} y_i)`) and verify both CCW and CW inputs yield identical outward solid orientation and positive enclosed volume.
4. **High-Aspect-Ratio & Tapered Regimes (`makeSlenderRect2D(100, 10)`)**:
   - On `>= 10:1` aspect-ratio profiles (and tapered roofs/drafts where ridge edges outnumber end-hip edges), mean vertex elevation does *not* equal maximum roof/medial ridge height. Test distinct parameter regimes so accidental coincidence on `1:1` squares cannot mask wrong formulas.
5. **Tilted / Off-Origin Affine Frames**:
   - Include at least one translated and tilted plane/axis not aligned with global `X/Y/Z` (`origin != [0,0,0]`, skew normal such as `[-0.8, 0, 0.6]`) to catch hard-coded `z = 0` projections or axis-aligned bounding-box shortcuts.

---

## Pillar 3: Floating-Point Numerics, Half-Cell Welding & Admission Guards

1. **27-Neighbor Spatial Welding Only (Zero Single-Cell `Math.round` / `Math.floor` Vertex Keys)**:
   - **Forbidden Anti-Pattern** (hard-blocked in CI by `pnpm check:antipatterns`):
     ```ts
     // WRONG: splits points 2e-9 mm apart when they straddle (k + 0.5) * tol!
     const key = `${Math.round(x / tol)},${Math.round(y / tol)},${Math.round(z / tol)}`;
     ```
   - **Required Pattern**: Use `SpatialVertexIndex27`, `weldPoints27`, or `weldPositions27` from `core/spatial-vertex-welder.ts` (insert into `Math.floor(coord / tol)` home bucket, query all `27` neighbor cells `dx, dy, dz in {-1, 0, 1}`, and compare exact squared Euclidean distance `d2 <= tol * tol`).
   - Verify tolerance-straddling coordinates with `makeHalfCellShift(tol)` (`(k + 0.5) * tol +/- 1e-9`).
2. **Scale-Aware & Unit-Consistent Tolerances**:
   - Distinguish linear distance tolerances (`mm`, default `1e-6 .. 1e-4`), squared-distance thresholds (`tol * tol`), dimensionless dot-product / angular tolerances (`rad` or `1 - cos(theta)`), and parametric domain tolerances (`(u1 - u0) * relTol`). Never compare `d2 <= tol` without squaring `tol`.
3. **Strict Non-Finite & Degenerate Input Refusal (`makeNonFiniteValues()`)**:
   - Every public spec/evaluator entry point must refuse `NaN`, `Infinity`, `-Infinity`, `0` (where strictly positive is required), and negative dimensions/tolerances with a structured `BarocssError` (`VALUE` / `CAPABILITY`) without mutating input documents or throwing raw `TypeError`.

---

## Pillar 4: Zero Dead / Untested Branches & Fallbacks

Every conditional branch, solver tier, and fallback path in a PR diff must be exercised by an explicit deterministic unit test:

1. **No Unverified Fallback Tiers**:
   - If an algorithm has a primary path (e.g., exact analytic intersection or degree-elevated rational fit) and a fallback path (e.g., Newton-refined marching, subdivision, or structured `CAPABILITY` refusal), write dedicated tests that deterministically trigger **each** branch and inspect the returned report/provenance field proving which branch ran.
2. **No Silent Error Swallowing**:
   - Never catch an exception and silently return an invalid/partial B-Rep, unflipped shell, or empty array when topology invariants fail. Either repair and re-verify with `checkBrep(..., { strict: true })` or throw a typed `BarocssError` with `diagnosticCode` and `recoveryHint`.
3. **Delete Dead Branches**:
   - If a defensive fallback cannot be reached by any valid or adversarial input without violating an earlier invariant, delete the dead fallback rather than shipping dark code.

---

## Pillar 5: Quantitative & Signed Assertions

Boolean `assert.ok(result)` or `faces.length > 0` assertions are insufficient. Every geometry test must assert exact or tightly bounded signed quantities:

1. **Closed-Form Analytic Volume, Area & Centroid**:
   - Compare `brepMassProperties(brep, 1).volume`, `brepSurfaceArea(brep)`, and `centroid` against independent closed-form formulas (e.g. `(w * d - Math.PI * r * r) * h` for a through-hole plate; `Math.PI * (R * R - r * r) * H` for a hollow tube; prismatoid/frustum volume for tapered extrusions/roofs) within tight relative/absolute tolerance (`1e-6` to `1e-4` depending on exact vs sampled NURBS).
2. **Signed Normals & Signed Continuity (Never Mask Flips with `Math.abs`)**:
   - Verify outward surface normals (`face.sense` applied to `dS/du x dS/dv`) using **signed** dot products (`dot3(nActual, nExpected) >= 1 - 1e-6`), never `Math.abs(dot3(n1, n2))` which silently passes `180 deg` inverted normals and inside-out negative-volume shells!
   - For `G1` / tangent continuity across shared edges, orient both face normals consistently with shell outward orientation and assert signed angular deviation `<= angleTolDeg`.
3. **Exact Topological Counts & Analytic Descriptors**:
   - Assert exact `[bodies.length, shells.length, faces.length, loops.length, innerLoopCount]` and verify preserved `face.analytic?.kind` (`'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus'`) where exact analytic surfaces exist.

---

## Mandatory Pre-Merge Protocol (`Author != Critic`)

Before squash-merging any core `barocss/cad` geometry/topology PR:

1. **Local Automated Gates (Author)**:
   - `pnpm check:antipatterns`
   - `node --test scripts/check-kernel-antipatterns.test.mjs`
   - `node --test packages/barocss-cad/test/adversarial-fixtures-meta.test.mjs` + all feature unit tests
   - `pnpm check:microkernel` (`0` violations)
   - `pnpm check:deps` & `pnpm check:api`
   - `pnpm type-check` & `eslint` on touched files
   - Wait for all GitHub Actions CI checks on the PR to turn GREEN.
2. **Independent Adversarial Peer Review (`Author != Critic`)**:
   - Request adversarial review from a peer engineer/agent who did **not** author the diff (`[review-request] PR #<num>`).
   - The critic inspects the full diff against Pillars 1-5 and actively attempts to break it with **`>= 3` concrete adversarial counterexamples** (e.g., untested fallback branch, signed normal flip, multi-shell / inner-hole / CW winding / non-convex L or U / `10:1` slender / tilted frame / `(k + 0.5) * tol` half-cell boundary).
   - Merge **only** after every concrete counterexample found is either proven handled by a deterministic test or fixed and re-verified (`[review-ok]`).
