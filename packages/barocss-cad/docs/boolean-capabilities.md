# Boolean & Surface Intersection Capability Matrix

> Authoritative specification of supported coplanar, tangent, grazing, and branching Boolean geometries vs. typed non-manifold refusals in `@barocss/cad` (`analytic-boolean.ts`, `polyhedral-boolean.ts`, `prismatic-solid.ts`, `surface-intersection.ts`). Updated for Issue `#3225`.

---

## 1. Coplanar & Coincident Surface Booleans

| Geometry Pair | Union | Intersect | Difference | Handling Path & Notes |
|---|---|---|---|---|
| Axis-aligned coplanar boxes (partial overlap, flush top/bottom/side) | Supported | Supported | Supported | `booleanPrismatic` / exact 2D curved arrangement |
| Face-on-face abutting boxes (shared coplanar plane, zero overlap volume) | Supported (single fused manifold body) | Empty (`[]`) | Supported (target unchanged) | `booleanPrismatic` / `polyhedralBoolean` |
| Non-axis-aligned tilted coplanar planar solids | Supported | Supported | Supported | `polyhedralBoolean` (exact rational) / `booleanAnalytic` |
| Coplanar cylinder & box caps (flush top/bottom, crossing cylinder wall) | Supported | Supported | Supported | `booleanAnalytic` (`same()` coplanar boundary cut) |
| Coincident coaxial cylinders, cones, spheres, tori (identical or partial overlap / sector) | Supported | Supported | Supported | `revolutionCuts` + coincident NURBS boundary splitting |
| Coincident freeform NURBS faces (identical OR small sub-patch inside larger NURBS patch `#3225`) | Supported | Supported | Supported | `analytic-boolean.ts` asymmetric 2D overlap detector (`overlapOn`) — skips marching and cuts directly along shared boundaries |

---

## 2. Branching & Crossing Curved Surface Intersections

| Geometry Pair | Union | Intersect | Difference | Handling Path & Notes |
|---|---|---|---|---|
| Equal-radius crossing cylinders (Steinmetz, orthogonal 90° & oblique 30°/45°/60°) | Supported | Supported (exact `16·r³ / (3·sin α)`) | Supported | `analytic-boolean.ts`: exact pair of crossing ellipse planes through intersection center `O` |
| Partial-penetration crossing cylinders (`|r1 - r2| < gap < r1 + r2`, equal or unequal radii) | Supported | Supported | Supported | `analytic-boolean.ts`: smooth ψ-reparameterized closed return loops (`θ = mid - half·cos ψ`) |
| Internally tangent crossing cylinders (`gap = |r1 - r2|`, double-zero branch point) | Supported | Supported | Refused (non-manifold pinch wall) | `analytic-boolean.ts`: double-zero split into 4 branch pieces meeting at the tangent point; strict `touchChecked` refuses non-manifold difference |
| Viviani's curve (sphere `R` × internally tangent cylinder `r = R/2` at offset `R/2`) | Supported | Supported (exact `(4/3)·R³·(π/2 - 2/3)`) | Refused (non-manifold shell self-touch) | `analytic-boolean.ts` + `throughPole` pole-splitting |
| Off-center / partial sphere × cylinder & coaxial sphere × cylinder | Supported | Supported | Supported | `revolutionCuts` exact coaxial circles / `march` |
| Crossing cone × cylinder, offset cones, crossing torus × cylinder | Supported | Supported | Supported | `analytic-boolean.ts` + `intersectPatches` |

---

## 3. Tangent & Grazing Contacts

| Geometry Pair | Behavior | Notes |
|---|---|---|
| Shallow external grazing (e.g. `0.01 mm` overlap on crossing cylinders or `1e-4 mm` box-cylinder edge graze) | **Supported** (strict valid manifold, exact volume) | Verified in `conformance/rb4-oracle/` and `robustness/corpus/fuzz/` |
| Externally tangent parallel cylinders / spheres (`d = r1 + r2`) under `union` | **Supported** (2 separate manifold bodies, D204) | Disjoint outer regions remain distinct valid bodies |
| Plane tangent to torus equator / top circle under `union` | **Supported** (strict valid manifold) | Tangent circle does not create slit edges |
| Non-upright internally tangent subtraction (`box - tangent cylinder`, `cyl - tangent inner cyl`, `sphere - tangent box`) | **Typed Refusal (`GEOMETRY`)** | Result boundary self-touches along a zero-thickness edge or vertex (`not a manifold solid`); refused cleanly instead of returning corrupted topology |
| Upright prismatic crescent (`circle - internally tangent inner circle`, `box - upright tangent cylinder`) | Evaluates with `KNOWN` tangent-contact classification (`D195`) | Preserved per D195 (`scripts/rb/stages.mjs: crescentContacts`) |
| General freeform 2D overlapping patches passed directly to `intersectPatches(..., { detectOverlap: true })` | **Typed Refusal (`SURFACE_INTERSECTION`)** | `'surfaces overlap over a 2D region'` — callers (`analytic-boolean.ts`) handle 2D coincidence via boundary cutting before calling `intersectPatches` |

---

## 4. Conformance & RB Verification Suites

- **Analytical Oracle Conformance (`conformance/rb4-oracle/`)**: 7 exact curved-Boolean oracle cases (Steinmetz, 45° crossed cylinders, grazing slivers, rotated cylinder-box).
- **Coplanar / Tangent / Branching Conformance (`conformance/rb5-boolean/`, `#3225`)**: 8 committed fixtures covering coplanar overlap/abutment/tilted planes, 30° oblique Steinmetz, partial-penetration equal-radius cylinders, internal-tangent crossing cylinders, Viviani figure-8 intersection, and coincident sub-patch ruled NURBS lofts.
- **RB Fuzz Corpus (`robustness/corpus/fuzz/fuzz-3225-*.json`)**: 6 committed regression fixtures plus seeded `degenerateBooleanCaseOf(rnd)` generator in `scripts/rb/fuzz-gen.mjs`.
